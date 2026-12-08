Flan
====

Flan is the language that the [`flan` command](../flan-cmd/README.md) runs,
that [`fvi`](../fvi/README.md) evaluates against each value it reads, and
that the `flan` library evaluates for any context embedding it. A Flan
**program** is statements, evaluated in order: expressions, declarations
(`const` and `let`), assignments, and function statements, with blocks, `if`,
named blocks, `while`, and functions directing what is evaluated. An **expression**
starts from variables and literals and applies methods to their values:
every getter call, bracket form, call, and operator is a method call. Flan's
values are those of the [data model](../data-model/README.md), and Flan is a
strict superset of [FVAL1](../formats/fval1/README.md), in both its values
and its syntax: every FVAL1 value is an expression of Flan, which evaluates
to that value. Flan text is evaluated as a program, or else read as data:
the [data format](../runtime/data-formats.md#reading-flan-code) `flanCode`
reads a program's text as its [AST](./ast.md), a value, as `fvi`'s
`--read-format=flan-code` does.

The part of an implementation that evaluates programs is the **language
runtime**. The runtime evaluates a program in an **environment**, a set of
bindings of names to values, which is how the program gets at what it
operates on: the context that invokes the runtime decides what the
environment binds, such as `fvi`'s binding of `it` to the value read.

This page is the specification of Flan: its programs and expressions, how
it extends FVAL1, how programs are evaluated, how they fail, and its
grammar. What parsing a program produces is on the
[Flan AST types](./ast.md) page. What it adds to the syntax of each type,
and the methods each type has, are on that type's page in the
[data model](../data-model/README.md) chapter, under "Flan syntax" and
"Methods"; the chapter's overview gives the meaning of each method that
more than one type has and the
[universal methods](../data-model/README.md#universal-methods). The
[runtime](../runtime/README.md) chapter describes the objects a program
works with, and the import sources it gets them from. How `fvi` evaluates a
program against each value read is described in the
[`fvi` manual](../fvi/README.md#expressions), and how `flan` runs one in
the [`flan` manual](../flan-cmd/README.md). How to write Flan code, its
layout and naming, is on the [code style](./style.md) page.

## Programs

A **program** is statements, evaluated in order: a
[top-level program](#top-level-programs), as `fvi` takes on its command
line, or the statements of a [block](#blocks) without its braces, as `flan`
runs from a file. A statement is an [expression](#expressions), a
[`const` declaration](#const-declarations), a
[`let` declaration or an assignment](#let-declarations-and-assignments), or
a [function statement](#function-statements); and a program may begin with
[imports](#imports), before its other statements. The expressions which direct
what is evaluated (blocks, [`if`](#if),
[named blocks](#named-blocks-and-break), [`while`](#while), and
[functions](#functions)) are expressions like any other, which this section
describes along with the statements, ahead of the
[expressions](#expressions) in general.

### Top-level programs

A `topLevelProgram` is one or more **statements**, each ended by a line break
or by a `;`; it is what a context that runs a program against values (such
as `fvi`'s command line) accepts, and its statements are evaluated in order.
A statement is an expression, a [`const` declaration](#const-declarations),
a [`let` declaration or an assignment](#let-declarations-and-assignments),
or a [function statement](#function-statements). An expression statement
may be marked with a `?` before it, as `?<operand>`, which puts the
expression in a position that [accepts `void`](#producing-void).

Each expression statement's value is **emitted**, as the program's result
for it: `fvi` writes it out. An expression which produces `void` emits
nothing. A top-level program is a function: of the function it emits its
results with, and, when it runs against a value (as `fvi` runs it against
each value read), of that value, its parameter `it`, which the program
refers to as it does any variable. The statements are its body, a block,
each expression statement `<expr>` in it a call of the emit function with
the optional argument `?<expr>` (see
[the AST page](./ast.md#from-text-to-nodes)). The emit function's
parameter name is `emit result`, which no identifier can write, so a
program refers to it only as `#ident("emit result")`, and then gets the
natural result of what it does with it: `#ident("emit result")(5)` emits
`5`, as the statement `5` would. The `?` puts nothing in a position which
accepts `void`; only a marked statement is in one.

The rest of this section's rules hold for a top-level program and for the
statements of a block alike; they are stated for an expression, and a
declaration ends where its expression does.

Outside every unclosed delimiter (`(`, `[`, or `{`), a line break which is not
inside a comment or a string ends the statement, and stands for a `;`. Nothing else is
considered: not what comes before the line break, and not what comes after it.
Inside a delimiter, and inside a comment, a line break is whitespace, as it is
everywhere else in Flan, and inside a string it is part of the string's token. To continue an expression across lines, put it in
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
on its line: an empty sequence, and an empty element (`;;`, a leading `;`, or a
`;` that begins a line after a statement a line break ended, which is `;;`
by the rule above), are syntax errors.

Write a line break between statements, and `;` only between statements that
share a line.

```
$ fvi '[1, 2, 3].length
it[@a]
it[@b]
["c"]
(it[@a]
  .type)' <<<'{ a: 1, b: 2 }'
3
1
2
[
  "c"
]
@int
```

### Imports

An **import** binds names to what a **source** binds them to, or imports a
source as a **namespace**:

```
import { <name>, <key>: <name>, ... } from <scheme>:<path>
import <namespace> from <scheme>:<path>
```

Each `<name>` alone binds that name to the source's binding of it; each
`<key>: <name>` binds `<name>` to the source's binding of `<key>`, renaming
it, as destructuring writes it. There is at least one, separated by commas,
with a comma after the last allowed; each name is an identifier which is not
a reserved word. An import binds its names as a `const` would: from the
statement after it on, for the rest of the program, functions included, and
they cannot be assigned to. No name may be bound twice: by two imports, or by
an import and a declaration of the program's top; nor, in a top-level
program which runs against a value, may an import bind that value's name
(`fvi`'s `it`), which would hide it. (In the [AST](./ast.md#program), the
imports are the program's `Program` node's, around its body.)

A **namespace import** declares its `<namespace>`, an identifier which is
not a reserved word, as an import declares a name, and from then on
`<namespace>.<name>` is a reference to the source's binding of `<name>` (an
identifier, or a string literal for any other name): the same as a name
imported by itself would be, found when the program is prepared. The `.` is
part of the reference, not a property or a method call, so
`formats.json.write(...)` calls the method `write` of the source's `json`.
The namespace's name is written only before a `.` and a name; anywhere else
it is no value, and a syntax error. A declaration of the same name in a
scope inside the program's (a function's parameter, say) hides the
namespace there, as it would any import. (In the AST, the namespace import
binds each name the program refers to under the name `<namespace>.<name>`,
which is what each reference is: see [`Import`](./ast.md#import).)

Imports come only at the **top of a program** (a
[top-level program](#top-level-programs), or the statements of a block
without its braces, as `flan` runs them), before any other statement, each
ended as a statement is, by a `;` or a line break. An import anywhere else
(after another statement, inside a block or a function, or in text which is
a lone expression) is a syntax error. So every import is known before
anything is evaluated, written where a reader sees it, with no hoisting.
`import` is no reserved word: only at the start of a statement, followed by
a `{` or a word, does it begin an import; anywhere else it is a name like
any other.

A source is `<scheme>:<path>`: the scheme, an identifier; a `:`; and the
path, an identifier, or nothing at all for the scheme's root (`cap:`,
`core:`). The three are written with nothing between them, so that a source
with no path ends at its `:`: `import { stdout } from cap:` at the end of a
line is a whole import, and the next line a statement of its own.

Which sources there are, and what each binds, is up to the context which
prepares the program (see [import sources](../runtime/imports.md)): `fvi`
and `flan` offer the system's namespaces, `core:base`, `core:dataFormats`,
`core:errors`, `core:implementation`, `core:tty`, `core:intrinsics`, and
`core:` itself, which hold only values
that are the same everywhere; and `cap:`, the program's capabilities
(`stdout`, `stdin`, `fileSystem`, and the like). An import of a source the
context does not offer, or of a name its source does not bind, is an error
when the program is prepared, before any of it is evaluated. Every program
has the
[universal prelude](../runtime/imports.md#the-universal-prelude): imports
it has without writing them, the first of its imports, of the classes
`Base`, `Value`, `Object`, the data types' classes (`Int`, `String`, and so
on), `Error`, and `Function`. A program given on a command line
(`fvi '...'`, `flan --eval '...'`) has the
[command-line prelude](../runtime/imports.md#the-command-line-prelude) too:
imports of the names of `cap:`, of `intrinsics`, and of the namespaces
`base`, `dataFormats`, `errors`, `implementation`, and `tty`. A prelude's
names are declared as any import's are.

```
$ flan --eval 'import { json } from core:dataFormats
json.write(stdout, { a: [1.5] }, layout: @compact)'
{"a":[1.5]}

$ flan --eval 'import formats from core:dataFormats
formats.json.write(stdout, { a: [1.5] }, layout: @compact)'
{"a":[1.5]}

$ flan --eval 'import formats from core:dataFormats; => formats'
program:1:42: Cannot use namespace `formats` as a value; name one of its bindings, `formats.<name>`.

$ fvi --no-read --write-format=compact 'import { Function: F } from core:base; [iota.class == F]'
[true]

$ flan --eval 'stdout = 1'
program:1:1: Cannot assign to import `stdout`.
```

### `const` declarations

A **`const` declaration** is a statement, not an expression: the word
`const`, a name, an `=`, and an expression.

```
const <name> = <expression>
const ?<name> = <expression>
```

It evaluates the expression and binds the name to its value, and it yields no
result of its own. It stands only where a statement does, in a statement
sequence or a block: `const` inside an expression (in parentheses, in an array, among
arguments, and so on) is a syntax error, and so is a declaration given where
one expression is wanted.

* **The name** is an identifier (not a string), and not a reserved word:
  `void`, the keyword values (`true`, `false`, `null`, `undefined`,
  `infinity`, `nan`), and the words of Flan's statements and keyword forms
  (`const`, `let`, `if`, `else`, `block`, `breaker`, `while`, `break`,
  `continue`, `fn`, `return`), and the operator words `as` and
  `instanceof`, name no variable. Or it is written
  [`#ident("<name>")`](#expressions), which declares any name at all, those
  included: `const #ident("a b") = 1` and `const #ident("void") = 2`, each
  then referred to by the same form.
* **The expression** is any expression, to the end of the statement: in
  `const x = a ?? b`, the name is bound to what the whole `void` wrangler
  produces. It must produce a value: one which
  [produces `void`](#producing-void) is a runtime error, unless the
  declaration is optional (below).
* **An optional declaration**, `const ?<name> = <expression>`, binds the name
  to `void` where the expression produces `void`, as an omitted
  [optional parameter](#functions) is bound: a reference to it then produces
  `void`, which is the usual error where a value is required, and takes
  `??` (`x ?? 0`), the [presence test](#the--operator) (`x?`), or an
  [optional argument](#expressions) (`f(?x)`). The `?` before the name marks
  it as one which may be `void`, as it does a parameter's. Where the
  expression produces a value, the declaration is like any other.
* **Scope.** The name is in scope in the statements after the declaration,
  through the end of the sequence, and nowhere else. It is not in scope in the
  declaration's own expression, nor in the statements before it: a variable
  of that name there refers to whatever binding is in scope there, and with
  none it is an unbound variable.
* **One declaration of a name per sequence.** A second declaration of a name
  in the same sequence, by a `const`, a
  [`let`](#let-declarations-and-assignments), or a [function
  statement](#function-statements), is a syntax error.
* **Shadowing.** A declaration may give a name which the environment already
  binds, such as `it` or `iota`. From the next statement on, the name refers
  to the declaration's value; the declaration's own expression still sees the
  environment's binding, so `const it = it[@a]` narrows `it` for the rest
  of the sequence.

Flan's scoping is **lexical**: a variable refers to the binding which is in
scope at the place in the text where the variable is written, which is the
nearest declaration of its name before the statement it is in, or else the
environment's binding of the name (or the run of [function
statements](#function-statements) it is in). Which binding that is depends
only on where the name is written.

A value of any type can be bound, an object included:

```
$ fvi --no-read --write-format=compact 'const n = [1, 2, 3].length
[n, n]
const make = iota
const first = make()
const second = make()
[first.sequence, second.sequence]
const shown = first.name ?? "(unnamed)"
shown'
[3,3]
[0,1]
"(unnamed)"

$ fvi --write-format=compact 'const it = it[@a]; it; it.length' <<<'{ a: [1, 2] }'
[1,2]
2

$ fvi --no-read 'x; const x = 1'
program:1:1: Unbound variable: `x`.

$ fvi --no-read 'const x = 1; const x = 2'
program:1:20: Cannot declare `x` twice.

$ fvi --no-read '[const x = 1]'
program:1:2: Cannot use `const` except to begin a statement.
```

### `let` declarations and assignments

A **`let` declaration** declares a **variable**: a name bound to a value
which an **assignment** may later change. Both are statements, not
expressions.

```
let <name> = <expression>
let ?<name> = <expression>
let ?<name>
<name> = <expression>
<name> = ?<operand>
<name> <op>= <expression>
```

* **A `let` declaration** is a [`const` declaration](#const-declarations)
  but for the word, with the same rules for its name, its expression, its
  scope, and declaring a name once per sequence or block. What it binds the
  name to is a variable holding the expression's value.
* **An assignment** is the variable's name (an identifier, or
  `#ident("<name>")`), an `=`, and an expression, to the end of the
  statement. It evaluates the expression and gives the variable its value,
  and yields no result of its own: a context which writes each result, as
  `fvi` does, writes nothing for it. The expression must produce a value,
  as a declaration's must.
* **What may be assigned.** The name must be that of a variable which a
  `let` declares where the assignment is: by a statement before it in its
  sequence or block, or in one around it, a function's body included, as
  [lexical scoping](#const-declarations) finds the binding of any name. A
  name which is a `const`, a parameter, or a function's name there, or
  which no `let` declares (a name the environment binds, such as `it`,
  included), is a syntax error, as is an assignment before the `let`
  which declares its name.
* **An assignment is a statement.** It has no value, and stands only where
  a statement does: an `=` inside an expression (`if (x = 1)`, `a = b = c`)
  is a syntax error, as is one after a statement's expression which is no
  variable's name alone (`x.y = 1`, `(x) = 1`), since only a variable is
  assigned.
* **`void`.** A variable declared `let ?<name>` may hold `void`: its
  declaration's expression may produce `void`, as an
  [optional declaration's](#const-declarations) may, and it may omit the
  `=` and the expression, holding `void` from the start. Giving it `void`
  later takes a `?` at the assignment too, `<name> = ?<operand>`, since
  accepting `void` is always [explicit](#producing-void): the operand is
  one operand (in parentheses, if it is more), in a position which
  accepts `void`. A plain assignment of an expression which produces `void`
  is a runtime error even to such a variable, and an assignment with `?` to
  a variable declared without `?` is a syntax error. A reference to a
  variable which holds `void` produces `void`.
* **Compound assignments.** For each [arithmetic](#arithmetic-operators)
  and [bitwise](#bitwise-operators) operator, a compound assignment
  operator is it followed by `=`, as one token: `+=`, `-=`, `*=`, `/=`,
  `%=`, `**=`, `<<=`, `>>=`, `&=`, `^=`, and `|=`. `<name> <op>= <expr>` is
  `<name> = <name> <op> (<expr>)`: it gives the variable the operator's
  result with the variable's value as the left operand and the
  expression's as the right, whole (so `x *= a + b` multiplies by the sum),
  and the variable is read once. It is an assignment in every other way:
  the same variables may be assigned, and it is a statement. It is the
  operator's call, with the operator's rules, `void` included: neither the
  variable's value nor the expression's may be `void`, and no `?` follows
  the operator. There are no others (no `??=`, `&&=`, or `||=`).
* **Closures.** A [function](#functions) made where a variable is in scope
  refers to the variable itself, not to the value it held when the
  function was made: it sees every later assignment, its own included, and
  so does every other function which refers to the variable.
* **Each time round.** A `let` makes a new variable each time it is
  evaluated: a `let` in a [`while`](#while)'s body makes one for each time
  round, so a function made in one time round refers to that time round's
  variable.

```
$ flan --eval 'let n = 0
let i = 1
while (i <= 100) {
  n = n + i
  i = i + 1
}
=> n'
5050

$ flan --eval 'let n = 0
let i = 1
while (i <= 100) {
  n += i
  i += 1
}
=> n'
5050

$ flan --eval 'fn counter() {
  let n = 0
  return fn () { n = n + 1; return n }
}
const next = counter()
next()
next()
=> next()'
3

$ flan --eval 'let ?found
const xs = [3, 8, 5]
let i = 0
while (i < xs.length) {
  if (xs[i] > 4) { found = xs[i]; break }
  i = i + 1
}
=> found ?? @none'
8

$ flan --eval 'const c = 1; c = 2'
program:1:14: Cannot assign to `const c`.
```

### Blocks

A **block** is an expression made of statements: a `{`, statements ended as
a [top-level program](#top-level-programs)'s are (by a line break outside
every delimiter and comment, or by a `;`), and a `}`. Its last statement may be a
**result**, `=>` and an expression:

```
{ <statement>; ...; => <expression> }
```

The block evaluates its statements in order, each once, and then its
result, and it produces the result's value; without a result, or if the
result produces none, the block [produces `void`](#producing-void). A
result marked with a `?`, `=> ?<operand>`, is in a position which
[accepts `void`](#producing-void). The
statements' own values are not used. A `=>` statement anywhere but last in a
block is a syntax error, and so is one in a top-level program, which has no
result. A block holds at least a statement or a result: `{}` is the empty
record, and an empty element (`{ ; }`) is a syntax error, as in a
top-level program. A block that does nothing is written `{ void }`, or
simply `void`, which is the same.

A block is a scope of its own: a name it declares (by a `const`, a
[`let`](#let-declarations-and-assignments), or a
[function statement](#function-statements)) is in scope from the statement
after the declaration through the end of the block, its result included, and
nowhere outside the block. It may declare a name which is in
scope around it, which the block's declaration then hides inside the block;
it may declare a name only once itself.

**Block or record.** A block and a record literal both begin with `{`. What
follows the `{` decides: it is a record if it is a `}` (the empty record), a
`...`, a record key and a `:`, a parenthesized expression and a `:`, or an
identifier and a `,` or a `}`; it is a block otherwise, whether or not what
follows is a valid block. So `{ a: 1 }` is a record, `{ a }` and `{ a, b }`
are records (not valid ones yet), and `{ a; }` and `{ a.b() }` are blocks.
A reserved word is not an identifier, so `{ void }` and `{ true }` are
blocks.

```
$ fvi --no-read --write-format=compact '{ const n = [1, 2, 3].length; => [n, n] }
const n = 5
{ const n = 1; => n }
n
{ stdout.printStr("printed\n") }
[{ => 1 }, { a: { => 2 } }]'
[3,3]
1
5
printed
[1,{a:2}]

$ fvi --no-read '{ => 1; 2 }'
program:1:9: Cannot use a `=>` statement except as the last of a block.

$ fvi --no-read '1; => 2'
program:1:4: Cannot use a `=>` statement outside a block.
```

**A stated result must be used.** A `=>` statement, or a `break` with a
value (named or a loop's), which gives the value of an expression whose
value is not used is a syntax error, since it can only be a mistake. A
value is not used where the expression is a statement of a block (not its
result); and then neither are the values of an [`if`](#if)'s blocks, nor of
a block inside such a statement, and the block of a [`while`](#while) is
never used. So `if (c) { => 1 }`, `{ => 1 }`, and `block k { break k => 1 }`
as statements, and `=>` in a `while`'s block anywhere, are errors, while
`const v = if (c) { => 1 } else { => 2 }` and `=> block k { break k => 1 }`
are not, nor is a `break` or `continue` with no value. A
[top-level program](#top-level-programs)'s statements are not this kind
of statement: it emits their values.

```
$ flan --eval 'fn sign(n) {
  if (n < 0) { => @neg } else { => @pos }
}
=> sign(1)'
program:2:19: Cannot use a `=>` statement in an `if` whose value is not used; to give the function's result, use `return`.
```

### Keyword forms

The expressions which begin with a reserved word, `if` and `else`, `block`,
`while`, `fn`, and `try` (with `catch` and `finally`), and the escapes that
`break` (named or not), `continue`, `return`, and `throw` make, follow three
rules together:

* **A `{` is a block.** A `{` after the word and what goes with it
  (`if (<test>)`, `else`, `block <name>`, `while (<condition>)`,
  `fn <name>(<params>)`, `try`, `catch (<name>)`, `finally`) always begins a
  block, never a record (and after `throw`, a `{` always begins the braced
  form of [`throw`](#errors-as-values-try-and-throw)): `if (c) {}`
  is an empty block, and `if (c) { a: 1 }` is a syntax error inside the
  block. A block is required there, but for `fn`, which takes `=>` and an
  expression in its place as well.
* **One line.** Where a line break ends a statement (in a top-level program or
  a block, outside every delimiter), it ends these forms too, so a `{` of
  theirs, and an `else`, must be on the same line as what comes before them:
  `} else {` and `} catch (e) {`, not `else` or `catch` at the start of a
  line. Inside parentheses,
  brackets, or a call's arguments, line breaks are whitespace, and the parts
  of such a form may be on separate lines.
* **Not an operand.** Such a form ends the expression it begins: nothing may
  follow it in the expression, and no operator may take it as an operand,
  unless it is in parentheses. `if (c) { => 1 }.type` and
  `1 == if (c) { => 1 }` are syntax errors; `(if (c) { => 1 }).type` is
  not. It may stand wherever an expression may otherwise: as a statement, a
  `const` value, a block's result, an argument, an array element, or a
  record value.

### `if`

An **`if`** is an expression which chooses between two others by a test:

```
if (<test>) <block>
if (<test>) <block> else <block>
if (<test>) <block> else if (<test>) <block> ...
```

It evaluates the test, an expression in parentheses, which must produce a
`boolean`: if it produces `void`, or a value of another type, that is a
runtime error, located at the test. If the test is `true`, the `if`
evaluates the first block and produces what it produces; if `false`, the
`else` block, and produces what that produces, or, with no `else`,
`void`. Only the block the test chooses is evaluated. A block produces a
value only through its `=>` statement (see [blocks](#blocks)), so an `if`
which yields a value is written with one in each block:
`if (c) { => 1 } else { => 2 }`. `else` may be followed by another `if`
instead of a block, to choose among more than two.

An `if` is a [keyword form](#keyword-forms): its blocks are blocks, never
records, its `else` is on the line of the `}` before it (an `else` at the
start of a line is a syntax error), and it is an operand only in
parentheses.

```
$ fvi --no-read --write-format=compact 'const n = [1, 2, 3].length
if (n > 2) { => @long } else { => @short }
if (n == 1) { => @one } else if (n == 3) { => @three } else { => @other }
if (false) { => 1 }
[if (true) { => 1 } else { => 2 }, (if (false) {} else { => 3 }).type]'
@long
@three
[1,@int]

$ fvi --no-read 'if (1) { => 2 }'
program:1:5: If test must be a value of type `boolean`; got `int`.
```

### Named blocks and `break`

A **`block`** is an expression which evaluates a block that may end early,
with a value or with none; a **named `break`** ends it:

```
block <name> { ... }
break <name> => <expression>
break <name> => void
```

A `block` makes a new breaker, an object of class `Breaker` (see
[breakers](../runtime/breaker.md)), binds it for the block, and evaluates the
block. While the block is being evaluated, `break <name> => <expression>`
ends it at once with the expression's value, which must be a value: an
expression which produces none there is an error, as for any argument; and
`break <name> => void` ends it with `void`. A value marked with a `?`,
`break <name> => ?<operand>`, ends it with the operand's value, or with
`void` where the operand produces `void`, and is in a position which
[accepts `void`](#producing-void). If neither is evaluated, the
`block` produces what its block produces. A `break` ends whatever is being
evaluated inside the block, however deeply: the rest of an array, a call's
other arguments, an `if`, a `while`, an inner `block` (a `break` of an outer
block ends the inner `block` too, which produces nothing). A runtime error
in the block is not caught: it goes on out of the `block`.

A `break` is named when an identifier and then a `=>` follow the word
`break` directly; otherwise it is a loop's `break` (see [`while`](#while)),
so `break k` alone ends a loop with the value of `k`. A named `break` needs
no loop around it. The value after the `=>` is a whole expression, a `?:`
included, and a keyword form without parentheses; a `{` there begins a
record or a block expression (`break k => { a: 1 }` breaks with the
record). The word `void` alone there
(followed by the end of the text, a `;`, a `}`, `)`, `]`, `,`, or `:`, or,
where a line break ends a statement, a line break) means no argument (the
`break` gives `void`), rather than an argument which produces `void`; a
`void` which begins a larger expression (`void ?? 1`) is part of the value.

**The desugaring.** The breaker is bound under the name `break <name>`,
which is not an identifier, so the plain `<name>` is not bound:
`break <name> => void` is a call of the breaker's method `break`
(`#ident("break <name>").break()`), and `break <name> => <expression>`
passes it the expression's value. The other escapes are made the same way:
a `while` binds two breakers, under `break break` and `break continue`, and
a function whose body uses `return` binds one under `break return`, so that
`break`, `continue`, and `return`, with or without a value, are calls of
`break` on the variables of those names (see [`while`](#while),
[functions](#functions), and
[from text to nodes](./ast.md#from-text-to-nodes)). None of these names is
an identifier, so no declaration or parameter written with an identifier
can take one. A program can still name one with `#ident()`, to refer to it
or to declare it, and gets the result of what it wrote: in a function
whose body declares `const #ident("break return") = 5`, a later `return`
calls `break` on `5`, which is the runtime error for an `int`, which has no
such method. To have a breaker itself as a value, to pass it along, say,
write `breaker <name>`. Once the `block` which made a breaker has finished, a call
of its `break` is a runtime error (worded for a `return`, `break`, or
`continue` by that keyword; see [errors](./errors.md)). A breaker is an
identity-bearing object, so each `block` evaluated takes the next `iota`
sequence number.

A `block` and a `break` are [keyword forms](#keyword-forms). `<name>` is an
identifier, not a reserved word.

```
$ fvi --no-read --write-format=compact 'const items = [3, 1, 4]
block found { if (items[1] == 1) { break found => @one }; => @none }
block k { => [1, break k => 9, 3] }
block a { => [block b { break a => 1 }, 2] }
block k { => (breaker k).class.name }'
@one
9
1
@Breaker
```

### `while`

A **`while`** is an expression which evaluates a block again and again, for
as long as a condition is `true`:

```
while (<condition>) <block>
break
break <expression>
break void
continue
```

Before each time round, it evaluates the condition, which must produce a
`boolean`, as an `if`'s test must: if it is `true`, the block is evaluated,
and then the condition again; if it is `false`, the `while` ends, and
produces `void`. Inside the block (and the condition), `break` (or
`break void`) ends the `while` at once, with `void`, and
`break <expression>` ends it with the expression's value (which must be a
value, as with a named `break`), and `break ?<operand>` with the operand's
value or `void`, as with a named `break`; `continue`
ends the current time round at once, and the condition is evaluated again.
A `break` or `continue` refers to the innermost `while` around it in the
text, even from inside a [function](#functions) defined within that
`while`; one with no `while` around it is a syntax error, and so is a
value after `continue`. A `break`'s value follows the word directly, a
whole expression, a `?:` included, and a keyword form without parentheses,
and `void` alone there means no argument, as after a named `break`'s `=>` (see
[named blocks](#named-blocks-and-break)). What ends the `break` ends it with
`void`: the end of the text, a `;`, a `}`, `)`, `]`, `,`, or `:`, or,
where a line break ends a statement, a line break. So, as in JS, a `break`
followed by a line break breaks with `void`, and the next line is a statement of
its own. A `=>` directly after `break` is a syntax error.
A `while` and these words are [keyword forms](#keyword-forms).

A `while` is defined in terms of a [loop](./ast.md#loop), which repeats
forever, and two [`block`](#named-blocks-and-break)s, whose breakers
`break` and `continue` call:

```
while (c) { body }   is defined as
block break { loop { block continue {
  if (c) { body } else { break break => void } } } }
```

so `break` is `break break => void` and `continue` is
`break continue => void`, where a `block` named `break` or `continue` cannot
be written directly, those words being reserved. Since each time round
evaluates the inner `block`, each makes a new breaker, and takes the next
`iota` sequence number. To end an
outer `while` from an inner one, name a `block` around it: there is no
other syntax for it.

```
$ fvi --no-read --write-format=compact 'while (false) { stdout.printStr("never\n") }
block done { while (true) { while (true) { break done => @outer } } }
[while (true) { break @value }]'
@outer
[@value]

$ printf '3 1 4' | flan --eval 'import { debug, fval1 } from core:dataFormats

while (true) {
  const v = fval1.read(stdin) ?? (break)
  if (v == 1) { continue }
  debug.write(stdout, v)
}'
3
4

$ fvi --no-read 'continue'
program:1:1: Cannot use `continue` outside a loop.
```

With a [`let`](#let-declarations-and-assignments) variable, a `while` can
carry a value from one time round to the next, and so compute over as many
items as it likes, well past what [recursion](../limits.md#recursion-depth)
is guaranteed to reach:

```
$ flan --eval 'const xs = [3, 1, 4, 1, 5, 9, 2, 6]
let sum = 0
let i = 0
while (i < xs.length) {
  sum = sum + xs[i]
  i = i + 1
}
=> sum'
31
```

The same visit over an array's elements (or a string's, a `blob`'s, or a
record's properties) is the method
[`forEach`](../data-model/array.md#methods), which calls a function with
each index (or key) and value, skipping holes; a `break` or `continue`
in that function reaches a `while` around the call, as from any function:

```
$ flan --eval 'let sum = 0
[3, 1, 4, 1, 5, 9, 2, 6].forEach(fn (i, v) { sum = sum + v })
=> sum'
31
```

Its companion [`map`](../data-model/README.md#methods) makes a value of the
same type from the function's results, as in `[1, 2, 3].map(fn (i, v) =>
v * 2)`, and `filter` keeps the entries of a record or an array for which
the function yields `true`, as in `[1, 2, 3].filter(fn (i, v) => v != 2)`.

### Errors as values: `try` and `throw`

A program may catch an error and carry on, and raise one of its own. An
error is an object of the class `Error` (in [`core:base`](../runtime/error.md)),
carrying three things: its **problem**, a [pickle](../data-model/pickle.md)
saying what went wrong (the error's data: the system's problems are tagged
`core.problem.<Name>@1`, and a program's own may be tagged however it
likes); its **stack**, the frames which were being evaluated where the
error was made; and its **cause**, the error it wraps, if any.

```
try { <body> } catch (<name>) { <handler> } finally { <block> }
throw <error-or-problem>
throw { <problem>, cause: <error>, stack: <frames> }
```

* **`try` is an expression.** It evaluates its body and produces what the
  body produces, value or `void`. If the body throws an `Error`, and there is
  a `catch`, the handler is evaluated instead, with the error bound to the
  name in parentheses (which may be left out, `catch { ... }`), and the `try`
  produces what the handler produces. The name is in scope in the handler
  only, and, as a parameter is, cannot be assigned. A `try` passes `void`
  through, as an `if` does, and a `=>` in its body or handler whose value
  goes nowhere is an error, as in an `if`'s blocks.
* **`finally`** is evaluated on every way out of the `try`: when the body
  (or the handler) finishes, when it throws, and when a breaker (`return`,
  `break`, `continue`, `exit`) leaves through it. Its value goes nowhere, so
  a `=>` in it is always an error. A `try` has a `catch`, a `finally`, or
  both.
* **Breakers pass through.** A `catch` catches errors only: `return`,
  `break`, `continue`, a named block's breaker, and `exit` go through a
  `try` uncaught (its `finally`, if any, running on the way).
* **An error past a limit ends the run.** A value or text past one of the
  implementation's [limits](../limits.md) (an `int` too large, text or an
  array too long, values nested too deep to compare or write, text nested
  too deep to read) is outside what is promised, so the run ends at once:
  no `catch` catches it, and no `finally` runs on its way out, since once
  the run is ending, as little of the program as possible runs. The limits
  themselves are values a program can read:
  `core:implementation`'s [`limits`](../runtime/implementation.md).
* **`throw x`** throws: an `Error` again as it is (the same error, its stack
  unchanged); and a pickle as the problem of a new `Error`, whose stack is
  captured at the `throw`. Anything else is a runtime error.
* **`throw { <problem>, ... }`**, the braced form (after `throw`, a `{`
  always begins it), makes a new `Error` from a problem, which must be a
  pickle, and the keyword arguments `cause` (an `Error`) and `stack` (an
  `array` of frames, `[]` for none, in place of the stack captured at the
  `throw`), each optional, in either order, in any form a call's keyword
  arguments take (`:cause`, `cause: ?c`). They are evaluated in the order
  written, the problem first. A `cause` or a `stack` does not belong in a
  problem; these are where they go.
* **Both are construction**, the same as
  [`new Error(<problem>, cause: <c>, stack: <s>)`](#construction-new):
  `throw <pickle>` is `throw new Error(<pickle>)`, and the braced form is
  `throw new Error(<problem>, <keyword arguments>)`, each made at the
  `throw`. An error made with `new` may be kept or passed, and thrown later,
  with the stack of its `new`.
* **A `throw` produces no value**, as `return` does not: it is an escape,
  and it may stand wherever one may.

```
$ fvi --no-read --write-format=compact 'try { => [1][5] } catch (e) { => e.problem }'
#core.problem.IndexOutOfRange@1{index:5,length:1}

$ fvi --no-read --write-format=compact 'try { throw #my.Oops@1 { x: 1 } } catch (e) { => [e.problem, e.cause ?? @none] }'
[#my.Oops@1{x:1},@none]
```

**The stack** is captured when an error is made, as JS does it: the frames
from the innermost out, each a record `{ span, name? }`, the span of what
was being evaluated in the frame (in the first, where the error arose; in
each later one, the call of the frame inside it) and the name of the
function the frame is a call of, as a symbol (absent at the top of the
program and for an anonymous function). Making an error, with its stack,
takes time in proportion to the depth of the calls; throwing an error
already made does not.

```
$ flan --eval 'fn f() { throw #a@1(1) }; => try { => f() } catch (e) { => e.stack }'
[
  {
    name: @f,
    span: {
      length: 13,
      path: "program",
      start: 9
    }
  },
  {
    span: {
      length: 3,
      path: "program",
      start: 38
    }
  }
]
```

**An uncaught error** is reported as any runtime error is (see
[Errors](#errors)): at the span of the first frame of its stack (without a
location if the stack is empty), with its problem's message, which is the
errors catalog's for a system problem and the compact `debug` form of any
other pickle. [`core:errors`](../runtime/errors.md) has the functions which
render these, `messageOf()` and `locationOf()`.

```
$ fvi --no-read 'throw #my.Oops@1 { x: 1 }'
program:1:1-25: #my.Oops@1{x:1}
```

**What a `catch` catches:** a `catch` catches every `Error` a `throw`
throws, and of the system's own errors those converted to problems so far: the
errors of values and calls, such as an index out of range
(`core.problem.IndexOutOfRange@1 { index, length }`), a missing key, a method
or getter a value lacks, a wrong argument or count of arguments, and `void`
where a value is needed; and the errors of arithmetic, comparison, conversion
and coercion, and templates, such as division by zero
(`core.problem.DivisionByZero@1 {}`) and operands of different types; and
the errors of options, streams and files, the data formats' writing, and
hashing, such as a value JSON cannot write
(`core.problem.TypeNotWritable@1 { format, type }`); and a syntax error which
a call raises as the program runs, as a data format's `parse` or `read` does
(`core.problem.NotWellFormed@1 { format?, message, path?, line?, column? }`)
(the [errors catalog](./errors.md#runtime-errors) names each one's problem).
The errors past the implementation's limits pass through every `try`, by
design (above), and so do a program's own syntax errors, which arise before
it runs.

### Functions

A **function** expression makes a new function. The examples in this
section and the next bind functions with `const` and give some results with
`=>` in a block, to show functions as the values they are; the
[style guide](./style.md) names a function with a
[function statement](#function-statements), and gives a result with
`return`.

```
fn <name>(<params>) <block>
fn <name>(<params>) => <expression>
fn <name>(<params>) => ?<operand>
```

The name is optional. The parameters, in parentheses and separated by
commas, are the **positional** ones: the required ones, each an
identifier; then the optional ones, each `?` and an identifier (`?x`); and
then at most one rest parameter, `...` and an identifier. After all of
those come the **keyword** parameters (see [keyword
arguments](#keyword-arguments)), in any order: a required one, `<keyword>:
<name>`, and an optional one, `<keyword>: ?<name>`, with the shorthands
`:<name>` and `:?<name>` for a keyword which is the same as the name it
binds. Last of all may come a **keyword rest** parameter, `...: <name>`. A
`?` before a name marks what may be `void`, here a parameter the
call may omit; a `?` after an operand asks whether it has a value (see [the
`?` operator](#the--operator)). No two parameters bind the same name, no two
keyword ones have the same keyword, and neither a name nor a keyword is a
reserved word. A function is a [keyword form](#keyword-forms), and
its block, or its `=>`, must be on the line of its `)` where a line break
ends a statement. A body marked with a `?`, `=> ?<operand>`, is in a
position which [accepts `void`](#producing-void), as a block's marked
result is.

Evaluating a function expression makes a new
[function](../runtime/function.md), an object with an `iota` of its own
(taking the next sequence number), whose name is the function's name, if it
has one. The function closes over the environment the expression is
evaluated in: a call of it evaluates the block, or the expression after
`=>`, in a scope inside that environment, in which each required parameter
is bound to the argument in its place; each optional parameter to the
argument in its place, if the call gives one, and otherwise to
[`void`](#producing-void); the rest parameter, if there is one, to an array
of the positional arguments after those (empty if there are none); and each
keyword parameter to the keyword argument of its keyword, an optional one
to `void` if the call gives none; and the keyword rest parameter, if there
is one, to a record of the keyword arguments no keyword parameter takes
(empty if there are none). The call produces
what the block produces (its `=>` value, or `void` without one), or what
the expression produces. A call with fewer arguments than there are required
parameters, or, with no rest parameter, more than there are required and
optional ones together, is a runtime error, as is a call which gives a
keyword argument the function has no parameter for (unless it has a
keyword rest parameter, which takes any keyword), or leaves out one which
a required keyword parameter takes. A named function is bound to its
own name in that scope too, so that it can call itself; the name is bound
nowhere else, unless the function is a [function
statement](#function-statements).

An omitted optional parameter is bound, so referring to it is no unbound
variable, but the reference produces `void`, which is an error where a
value is required, as for any expression which produces `void`. A
[`void` wrangler](#the-void-wrangler) gives it a default (`x ?? 0`), the
[`?` operator](#the--operator) tells whether it was given (`if (x?) {
... }`), and an [optional argument](#expressions) passes it on, given or
not (`f(?x)`).

```
$ fvi --no-read --write-format=compact 'const add = fn (x, y) => x + y
add(2, 3)
const fact = fn f(n) => (n <= 1) ? 1 : n * f(n - 1)
fact(10)
const k = 10
(fn (first, ...rest) { => [first, rest, k] })(1, 2, 3)
add(1)'
5
3628800
[1,[2,3],10]
program:7:1-6: Function takes 2 arguments; got 1.

$ fvi --no-read --write-format=compact 'const greet = fn (name, ?greeting) => [greeting ?? "hello", name]
greet("Flan")
greet("Flan", "hi")
const f = fn (a, ?b, ...rest) => [a, b?, rest]
f(1)
f(1, 2, 3, 4)
greet()'
["hello","Flan"]
["hi","Flan"]
[1,false,[]]
[1,true,[3,4]]
program:7:1-7: Function takes 1 or 2 arguments; got 0.
```

#### Keyword arguments

A call's arguments are its **positional** arguments, matched to the
positional parameters by place, then its **keyword** arguments, each named
by a keyword and matched to the keyword parameter of that keyword:
`<keyword>: <expression>`, or `<keyword>: ?<operand>`, which leaves the
keyword argument out where the operand produces `void` (as an [optional
argument](#expressions) leaves out a
positional one). `:<name>` and `:?<name>` are shorthands for `<name>:
<name>` and `<name>: ?<name>`, passing a variable as the keyword argument
of its own name. The keyword arguments come after all the positional ones
(spreads included), in any order among themselves, and are evaluated in
the order written, after the positional ones; no keyword may be given
twice. A positional argument after a keyword argument, or a keyword given
twice, is a syntax error.

```
$ fvi --no-read --write-format=compact 'const box = fn (w, ?h, unit: u, label: ?l) => [w, h ?? w, u, l ?? @none]
box(2, unit: @cm)
box(2, 3, label: "door", unit: @in)
const unit = @mm
const label = "tile"
box(1, :unit, :?label)
box(1)'
[2,2,@cm,@none]
[2,3,@in,"door"]
[1,1,@mm,"tile"]
program:7:1-6: Function requires the keyword argument `unit`.
```

Among the keyword arguments, a **keyword spread**, `...: <expression>`,
gives the entries of the record the expression produces as keyword
arguments, each entry's key the keyword. Spreads and the other keyword
arguments may come in any order, and a keyword given more than once that
way is no error: as in a [record literal](../data-model/record.md), a later
one replaces an earlier one. A value which is not a record is converted to
one by [`as`](#spreads-and-as), as a record literal's spread is, and one
which does not convert is a runtime error. A keyword rest parameter and
a keyword spread together let a function pass on the keyword arguments it
does not take itself:

```
$ fvi --no-read --write-format=compact 'const opts = fn (x, ...: more) => [x, more]
opts(1)
opts(1, b: 2, a: 3)
const box = fn (w, unit: u, label: ?l) => [w, u, l ?? @none]
const wrap = fn (w, ...: rest) => box(w, unit: @cm, ...: rest)
wrap(2)
wrap(2, label: "lid")
wrap(2, unit: @in)'
[1,{}]
[1,{a:3,b:2}]
[2,@cm,@none]
[2,@cm,"lid"]
[2,@in,@none]
```

Methods take keyword arguments too: a method call's arguments are written
as a function call's are, and each method's description says which
keywords it takes. A keyword a function or a method does not take is a
runtime error, located at the call.

A **`return`** ends a call of the innermost function around it at once:
`return` alone with `void`, `return <expression>` with the
expression's value, and `return ?<operand>` with the operand's value, or
`void` where it produces `void`. Its value follows it as a `break`'s does (see
[`while`](#while)), so a `return` followed by a line break returns `void`,
as in JS. A `return` refers to the innermost function written around it,
never to one which only calls the function it is in; with no function
around it, it is a syntax error. A function whose body uses `return` makes
the breaker `return` invokes (taking the next sequence number) on each
call; one whose body does not makes none.

```
$ fvi --no-read --write-format=compact 'const sign = fn (n) { if (n < 0) { return @negative }; if (n == 0) { return @zero }; => @positive }
sign(-5)
sign(0)
sign(7)
(fn () { while (true) { return @fromLoop } })()
(fn () { return })() ?? @none'
@negative
@zero
@positive
@fromLoop
@none

$ fvi --no-read 'return 1'
program:1:1: Cannot use `return` outside a function.
```

A `break` reaches out of a function: a function made inside a `block` can
end it with `break <name> => ...`, and one made inside a `while` can end
the loop with `break`, or go round again with `continue`, wherever the
function is called from, as long as the `block` or `while` is still being
evaluated. A call after that is the runtime error of a finished breaker.

```
$ fvi --no-read --write-format=compact 'block k { const f = fn () { break k => @out }; f(); => @never }
while (true) { const stop = fn () { break @done }; stop() }
const late = block k { => fn () { break k => 1 } }
late()'
@out
@done
program:3:35-46: Cannot `break`: its block has finished.
```

### Function statements

A statement which is a named function expression and nothing else (nothing
after it in the statement, and not in parentheses) is a **function
statement**:

```
fn <name>(<params>) <block>
fn <name>(<params>) => <expression>
```

It is not an expression, and yields no result of its own: like a
[`const` declaration](#const-declarations), it binds its name, to the
function, for the statements after it in its list or block, the result of a
block included. As for a `const`, a statement before it does not see the
name (there is no hoisting, unlike JS's function declarations), a name is
declared once per top-level program or block, by a function statement, a
`const`, or a `let`, and a second declaration is a syntax error, and the name may hide a binding of the
same name outside the block. A function statement is evaluated when its turn
comes, making a new function each time, as a function expression does.

Adjacent function statements, with no other statement between them, are a
**run**, and a run's functions are defined together: each closes over an
environment in which every name of the run is bound, so each can call any of
them, in either order, and they can be mutually recursive (the semantics of
`letrec`). A run of one is a function which can call itself by its name.
Anything else between two function statements (a declaration, an
assignment, or an expression) ends the run: a function in the earlier run does not see the
names of the later one.

Any other `fn` is an expression: one in parentheses, one with something
after it in the statement (as a call), and an anonymous one. `(fn f(x) =>
x)` is a function, bound to no name outside its own body. So `flan --eval
'fn f(x) => x'` prints nothing, since the text is a block without a result
(see [`flan`](../flan-cmd/README.md)), and `flan --eval '(fn f(x) => x)'`
prints the function.

How deeply calls can nest is bounded: see [the limit on recursion
depth](../limits.md#recursion-depth).

```
$ fvi --no-read --write-format=compact 'fn isEven(n) => (n == 0) ? true : isOdd(n - 1)
fn isOdd(n) => (n == 0) ? false : isEven(n - 1)
[isEven(10), isOdd(10)]
const start = 100
{ fn add(x) => start + x; => add(1) }'
[true,false]
101

$ fvi --no-read 'twice(2); fn twice(x) => x * 2'
program:1:1-5: Unbound variable: `twice`.

$ fvi --no-read 'const f = 1; fn f() => 2'
program:1:17: Cannot declare `f` twice.
```

### Doc comments

A **doc comment** documents what it is attached to: a file, a file-level
declaration, or a function's parameter. Unlike a comment, it is part of the
syntax: where one may stand, and what it documents, are checked when the
program is parsed, and its text can be kept in the program's
[AST](./ast.md) (below).

```
---
Sums of small numbers.
---

---
The sum of two numbers.
---
fn add(
  ---
  The first number.
  ---
  a,
  ---
  The second number.
  ---
  b
) => a + b
```

* **Delimiting.** A doc comment is laid out as a
  [multi-line string](../data-model/string.md#multi-line-strings) is, with
  dashes in place of the quotes: it opens with a run of three or more `-`,
  which ends its line, and its **content lines** run up to the first line
  whose first characters, after any spaces and tabs, are a run of dashes of
  the same length, which closes it. What follows the closing run on its line
  is read as it is after any other token.
* **Content.** The content lines follow a multi-line string's rules for
  indentation: the spaces and tabs before the closing run are the doc
  comment's indentation, which every content line must begin with (but for
  one of nothing but spaces and tabs, an empty line), and which is not
  content. A run of dashes beginning a content line closes the doc comment
  if it is the opening run's length, is content if it is shorter, and is a
  syntax error if it is longer; so a doc comment whose text has a line of
  three dashes is written with runs of four. Unlike a string's, a doc
  comment's text is raw: there are no escapes, a `\` stands for itself, and
  a control character other than a tab is a syntax error. The text is each
  content line's, each followed by a newline. It is Markdown, in spirit: no
  flavor of it is checked.
* **Attachment.** A doc comment documents what directly follows it, with no
  blank line between them, and nothing else but whitespace (not a comment).
  It may stand:
  * At the top of a file, before anything else, with a blank line after
    it: the file's doc comment, documenting the whole program.
  * Before a file-level `const` or `let` declaration, or a file-level
    [function statement](#function-statements): one at the top of a
    program, not in a block.
  * Before a parameter of a function, in its parameter list.

  A doc comment anywhere else is a syntax error, and so is one with a blank
  line or a comment between it and what it documents, or with nothing after
  it to document. A `---` anywhere is a doc comment's opening, never three
  minus signs: so one which does not end its line, as within an expression,
  is a syntax error, and a minus applied to a negated operand is written
  with a space, `- --1`. The file of a program given on a command line
  (`fvi`'s, or `flan --eval`'s) is its text.
* **No directives.** A doc comment has no `@`-directives, as a JSDoc comment
  does; its text is all prose.

A doc comment's text is not part of the program's meaning, and is left out
of its AST unless the parse is asked to keep it (the `docs` option of the
library's parse, and [`flan --debug-ast=docs`](../flan-cmd/README.md)):
then it is the `doc` of the [`Program`](./ast.md#program) (the file's), of
the [`VarDef`](./ast.md#vardef) or [`Function`](./ast.md#function) a
declaration or function statement is, and of the parameter's record.

```
$ printf 'const a = 1\n---\nDoc.\n---\n\nconst b = 2\n' | flan -
stdin:2:1: Cannot have a blank line between a doc comment and what it documents.

$ flan --eval '1 --- 2'
program:1:6: Expected a line break after the opening dashes of a doc comment.
```

## Expressions

An expression is a variable, a literal, a [template](#templates), a
parenthesized expression, or one of the [keyword forms](#keyword-forms) (a block, an `if`, a named block, a
`while`, a function, and the escapes `break`, `continue`, and `return`); or
it is an expression followed by a getter call, a method call, a bracket
form, or a call, which applies to the value of the expression before it, its
**receiver**; or it is a [prefix operator](#prefix-operators) and the
expression after it, its operand; or it is two or more of those with binary
operators between each and the next, as the
[operator clusters](#operator-clusters) allow; or it is a
[conditional](#the-conditional-operator), `c ? a : b`. The names in
backticks below are those of the [grammar](#grammar) at the end of this
page.

* A `variable` is an [identifier](../data-model/README.md#identifiers) (a
  letter or `_` followed by letters, digits, and `_`, such as `it`, `x_1`,
  or `_`), which names a binding in the environment the expression is
  evaluated in. Which names are bound is the program's and the evaluating
  context's business: a program [imports](#imports) what it uses, and `fvi`
  binds `it` to the value that was read (not with `--no-read`), as its
  [manual](../fvi/README.md#expressions) describes. The words of Flan's
  statements and keyword forms (`const`, `let`, `if`, and the rest; see
  [`const` declarations](#const-declarations)) are never variables, and nor
  are the words the value syntax reserves (`true`, `false`, `null`,
  `undefined`, `infinity`, `nan`, and `void`): the first six are literals,
  and `void` is an expression which produces `void` (the empty
  [block](#blocks), as `{ void }` is). As an array element or a record
  entry's value, where `void` would be no element or no entry, `void` is
  the syntax of the literal there, with the same sense: an array
  [hole](../data-model/array.md#fval1-syntax), and a record's
  [`void` entry](../data-model/record.md#flan-syntax). Anywhere else a value
  is required, `void` is the usual error for an expression which produces
  `void`. A word which is not an identifier (`Tag@1`, `a@b`) is a syntax
  error.

  A variable is also written `#ident("<name>")`: the word `ident` directly
  after a `#`, then one string in parentheses, whose content is the name.
  `#ident("<name>")` writes an identifier of any name, and stands where an
  identifier is written and nothing else there writes an arbitrary name: as a
  variable, and as the name of a
  [`const` declaration](#const-declarations). (The name after a `.`, a
  record key, and a symbol each take a string for that, and a pickle's
  tag a quoted tag, so the form is not written there.) This is the general
  way to write a variable, since a binding's name may be
  any string, and the identifier by itself is the common way, for a name
  which is an identifier and not a reserved word. The two mean the same:
  `#ident("it")` is `it`, and each is the reference to the binding of that
  name which is in scope where it is written, an environment's or a
  [declaration](#const-declarations)'s. `#ident("a b")`,
  `#ident("const")`, and `#ident("")` are references to variables which
  have no other spelling.

  The string is a literal, in either of its
  [forms](../data-model/string.md#fval1-syntax), and nothing else: what is
  between the parentheses is not an expression, so the name is fixed by the
  text, as a quoted symbol's is, and is never computed. Whitespace and
  comments may stand before the `(` and on either side of the string, as
  they may within `#quant[...]`; none may stand between the `#` and the
  word. Anything but one string between the parentheses is a syntax error.
  `ident` is this form's word only when it is the whole of what follows the
  `#`: `#ident@1(...)` and `#ident.x@1(...)` are pickles, whose tags
  those are.

  ```
  $ fvi --write-format=compact '#ident("it").length; [#ident("it")[0], it[0]]' <<<'[7, 8]'
  2
  [7,7]

  $ fvi --no-read '#ident("two words")'
  program:1:1-19: Unbound variable: `#ident("two words")`.

  $ fvi --no-read '#ident(it)'
  program:1:8: Unexpected token `it`; expected a string.
  ```
* A `literal` is any value written in the value syntax, of any type, with
  comments and whitespace inside it as that syntax allows, but without the
  `fval1:` format prefix (writing one is a syntax error). The value syntax here
  is Flan's, which is FVAL1's with one extension: a pickle or hash tag, or a
  `quant` unit, may be outside its FVAL1 syntax, quoted or unquoted
  (`#"Odd Tag"(1)`, `#"widget"(1)`, `#core.DataFormat {}`), as the
  [`pickle`](../data-model/pickle.md#flan-syntax) page describes. In FVAL1
  input, such tags are a syntax error.
* The **value positions** of a compound literal are an array element, the
  count of a hole run, and a record value, and each holds an expression,
  written as it stands, which ends at the `,` or the closing bracket after it:
  `[it, it.length]`, `[void * n]`, `{ a: it[@x], n: "abc".length }`.
  A word there is a variable, as anywhere else in an expression, and a literal
  there may be followed by a getter call or any of the other forms, which
  applies to it: `[[1, 2][0]]` is `[1]`. A literal count by itself, as in
  `void * 3`, is a hole run's count as in FVAL1; a number literal with
  anything applied to it is not a count (`[void * 3 .type]` is a syntax
  error).
* The **key positions** are a record key and a pickle's tag. A word there
  is the key or the tag itself, as in FVAL1 (`{ value: 1 }` has the key
  `@value`), so an expression there is written in parentheses, as a
  **part**: `{ (k): 1 }`, `#(t)(1)`, `#(t) [1]`.
* The **arguments** of a method call or a call, and the key of a bracket
  form, each hold an expression (or, among arguments, a spread entry, an
  optional argument, or a keyword argument, below),
  written as it stands, which ends at the `,` or the `)` after it among
  arguments, and at the `]` in brackets: `it.hash(it[@algorithm])`,
  `it[it[@k]]`,
  `it[@items][it[@n]]`, `it[[0, 1][1]]`. A word there is a
  variable, as anywhere else in an expression, so `it[a]` looks up the
  key or index that `a` is bound to, and the key `a` itself is written as
  a symbol, `it[@a]`. That is the opposite of a record literal's key
  position, and for a reason: a record entry's key position holds a key,
  which a word can write, while a bracket form holds an argument of the
  method `op []`, which may be any value, as any method's argument may. A
  literal there may be followed by a getter call or any of the other forms,
  which applies to it, and parentheses there are allowed, not needed:
  `it[(k)]` is `it[k]`.
* The payload of a pickle, `formPayload` in the [grammar](#grammar), in
  parentheses holds an expression: `#Tag@1(it.length)`, `#Tag@1(x)`. An
  array or record payload written directly is a compound literal with value
  positions of its own, `#Tag@1 [it]` or `#Unavailable@1 { reason: r }`.
  A construction takes its payload as it comes, whatever the tag, under a
  [standard pickle tag](../data-model/standard-pickle-tags.md) as under
  any other.
* A **spread entry** is `...` and an expression, as an element of an array
  literal or an entry of a record literal, anywhere among them and any number
  of times: `[...it, 1, ...it]`, `{ a: 1, ...it[@b], c: 2 }`. The
  `...` is one token, three dots with nothing between them, and whitespace and
  comments may follow it. Its expression ends as an element's does. A spread
  entry stands only among an array's elements or a record's entries, a
  pickle's array or record payload written directly included
  (`#Tag@1 [...it]`), and among a method call's or a call's arguments: not
  as a record's key or value (`{ a: ...it }` is a syntax error), not in a
  hole count, not between the parentheses of a pickle's payload, not in a
  `blob`,
  `hash`, or `quant` value, not as an expression of its own, and not in a
  bracket form, whose brackets hold one expression (`it[...k]` is a
  syntax error; the method call takes a spread, `it."op []"(...k)`).
* Among a method call's or a call's arguments, a spread entry is an
  **argument spread**, anywhere among them and any number of times:
  `it.f(...args)`, `it.f(1, ...a, 2, ...b)`. It spreads an array: its
  expression's result is an `array`, or a value converted to one by
  [`as`](#spreads-and-as), whose elements are arguments in its place, in
  order. An argument is a value, and a hole is never made one, so an array
  with a hole is a runtime error there, as is a value which does not
  convert.
* Among a method call's or a call's arguments, `?` and one operand is an
  **optional argument**, anywhere among them and any number of times: the
  operand's value as an argument where it produces one, and no argument at
  all where it [produces `void`](#producing-void), the arguments after it
  moving up: with `x` producing `void`, `f(?x, 1)` is `f(1)`, and `1` is the
  first argument. So a function passes on an optional parameter it was given
  or not: `fn g(a, ?b) => f(a, ?b)`. The `?` before the operand marks it as one
  which may produce `void`, as the `?` before an
  [optional parameter](#functions)'s name marks one which may be omitted;
  `f(b)` with an omitted `b` is the error for a `void` argument. The operand
  is evaluated once, and it is a single operand, with what follows it (a
  variable, a literal, a getter call, a method call, a bracket form, a call,
  a prefix operator's form, or a parenthesized expression): a binary
  operator or a conditional there is a syntax error, and is written in
  parentheses (`f(?(a ?? b))`). Whitespace may stand between the `?` and its
  operand. Since the arguments after an omitted one move up, an optional
  argument among a method's paired arguments re-pairs those after it:
  `r.with(@a, ?x, @b, 1)` with `x` producing `void` is
  `r.with(@a, @b, 1)`, whose pairs are `@a, @b` and then `1` alone.
* Among a method call's or a call's arguments, after all the positional
  ones, a keyword, `:`, and an expression is a **keyword argument**, and a
  keyword, `:`, `?`, and one operand an optional keyword argument, left out
  where the operand produces `void` (with the same rules for the operand as
  an optional argument's); `:<name>` and `:?<name>` are shorthands for
  `<name>: <name>` and `<name>: ?<name>`: `f(1, unit: @cm, :?label)`. A
  keyword is an identifier, not a reserved word, and the `:` may be written
  right after it (`unit:@cm`). Among the keyword arguments, `...: ` and an
  expression is a **keyword spread**, which gives the entries of a record
  as keyword arguments. See [keyword arguments](#keyword-arguments).
* In an array literal, `?` and one operand is an **optional element**,
  anywhere among the elements, and in a record literal, a key, `:`, `?`, and
  one operand is an **optional entry**: the element, or the entry, where
  the operand produces a value, and nothing at all where it produces `void`,
  as for an optional argument (with the same rules for the operand). So
  `[a, ?b, c]` has two elements or three, and `{ a: 1, b: ?x }` has the
  key `b` only where `x` has a value. An omitted element leaves no hole (the
  elements after it moving up), and an omitted entry removes nothing (an
  earlier entry or spread's property of the same key stays). A `?` marks no
  key, nor a spread (`{ ?a: 1 }` and `[...?x]` are syntax errors), and at
  the start of an expression, `[?x]` is an array literal with one optional
  element.
* An array literal may end with **indexed entries**, after its elements,
  spreads, and runs of holes (if any), each an index, `:`, and a value,
  which set the element at that index of the array the rest of the literal
  makes: `[...xs, 0: first, (n - 1): last]`. The index is an `int` literal
  that is not negative, or an expression in parentheses whose value must be
  such an `int` (anything else there is a syntax error, or for a
  parenthesized expression a runtime error). An index at or beyond the
  length lengthens the array, with holes before it, up to the most an array
  may hold (see [limits](../limits.md)); with two entries of the same
  index, the later one wins. The value is an expression; `void`, which puts
  a hole at the index; or `?` and one operand, an **optional value**, as
  for an optional element, which puts the operand's value at the index, or,
  where it [produces `void`](#producing-void), a hole there (lengthening
  the array as any index does). That is unlike an optional entry of a
  record, which, omitted, leaves a property of the same key as it was: an
  array has no index without a value, only a hole. The indexed entries come
  last: an element, a spread, or a run of holes after one is a syntax
  error. Each index is evaluated before its value, left to right after the
  rest of the literal. (A literal's `<int>:` is an indexed entry only
  directly in its brackets: `[c ? 1 : 2]` is a conditional, and a word
  followed by `:`, `[x: 1]`, is a syntax error, an index needing
  parentheses, `[(x): 1]`.)
* Nothing else in a literal holds an expression: not the digits of a `blob`
  or `hash` value (`#0x[fid1: (b)]` is a syntax error), not the unit or the
  number of a `quant` (`#quant[si.meter@1: (n)]` is a syntax error), and not
  the text of a string or of a quoted symbol or tag (a string has no
  interpolation).
* A compound literal (an array, a record, or a pickle) is a **value** when
  each of its value positions holds a literal value by itself (a nested
  compound literal being a value by this same rule), its key positions hold
  literal keys and tags, and it has no `void` entry and no spread entry; it
  then denotes that value, as in FVAL1, and a repeated key in a record is a
  syntax error. Otherwise it is a **construction**: one with a variable, a
  literal with something applied to it, or a parenthesized expression at a
  value position, a part at a key
  position, a `void` entry, or a spread entry, directly or within a nested
  compound literal (which is then a construction itself): `[it]`,
  `[[1, 2][0]]`, `[(1)]`, `{ (k): 1 }`, `[{ a: void }]`, `[...it]`. A
  pickle's payload in parentheses is the payload's own syntax, not a value
  position: an expression there which is a literal by itself is just that
  value, so `#Tag@1(1)` is a value as it is in FVAL1 (and so is `#Tag@1((1))`,
  parentheses being syntax only), and any other makes the pickle a
  construction. A pickle construction is a call of the
  [intrinsics object](../runtime/intrinsics.md)'s method
  [`pickle`](../data-model/pickle.md#the-method-pickle) with
  its tag and payload, and an array or record construction is a chain of
  calls of that object's and arrays' or records' methods (see
  [arrays](./ast.md#arrays) and [records](./ast.md#records) on the page on
  Flan AST types), evaluated left to right.
* A **parenthesized expression** is `(` then a single expression (not a list of
  statements, so a `;` inside the parentheses is a syntax error, as is an empty
  `()`) then `)`. It evaluates to that expression's result, and what follows the
  `)` applies to that: `(it[@a]).length`, `((1)).type`. Inside the parentheses,
  a variable is the reference it is anywhere else. Where an expression may
  begin, a `(` always opens a parenthesized expression; a pickle and a
  `blob`, `hash`, or `quant` value begin with a `#`, so a lone `[` there always
  begins an array. A `/` begins nothing but a comment.
* What follows a literal applies to the literal's value, as a whole: after a
  pickle with an array or record payload, a getter call applies to the
  pickle, not the payload (see
  [`pickle`](../data-model/pickle.md#flan-syntax)).
* Whitespace is allowed between any two tokens of an expression, so `it [1]`
  and `it[ 1 ]` mean the same as `it[1]`. As with values, a string
  or a number is a single token, in which whitespace is no separator. So is an
  unquoted symbol, and a `.` can belong to the token of a number or a symbol:
  `1.type` and `@sym.string` are each a single token, not a getter call on a
  literal. Parentheses, `(1).type` and `(@sym).string`, set the literal apart
  from the getter call, as the [`int`](../data-model/int.md#flan-syntax),
  [`float`](../data-model/float.md#flan-syntax), and
  [`symbol`](../data-model/symbol.md#flan-syntax) pages describe.

### Core syntax and transformations

Flan is designed around a small **core syntax** which has as few
[operators](#getter-calls-method-calls-bracket-forms-and-calls) as can be
managed: a variable, a literal, or a parenthesized
expression, and the method call `.name(arguments)` applied to an expression,
where `name` is an identifier or a string and each argument is an expression
or an argument spread. (This section is about expressions. A
[`const` declaration](#const-declarations) and a
[function statement](#function-statements) are statements, and no form of
expression is defined by them or defines them.) A variable's two spellings, the
identifier and `#ident("<name>")`, are one form written two ways: neither
is defined by the other, and neither is an operator form.
A construction is core syntax too, not an operator: it is the literal's own
syntax, with expressions where values would be, `void` where a property's
value would be, or spread entries among its elements or entries, and it means
the value it builds, as the [evaluation](#evaluation) rules say.
The [`void` wrangler](#the-void-wrangler), `a ?? b`, is core syntax as well,
and is an operator: it is what `a` produces if that is a value, and
otherwise what `b` produces, and it cannot be a call of a method of `a`,
since where `a` produces `void` there is no receiver to call one on.
So are the forms that direct evaluation, each of which is the node of the
[Flan AST](./ast.md) it parses to: a [block](#blocks), an [`if`](#if), a
[function](#functions), the loop that a [`while`](#while) is made of, and
the test of whether an expression produces `void` that the
[`?` operator](#the--operator) is made of (see
[from text to nodes](./ast.md#from-text-to-nodes)).
Every other form is defined by a transformation into the core syntax rather
than by a meaning of its own, most as a call of a method whose name the form
gives:

* The getter call `a.name` is defined as `a."get name"()`: a call, with no
  arguments, of the method whose name is `get`, one space, and the name
  written after the `.`. A method so named is a **getter**.
* The bracket form `a[k]` is defined as `a."op []"(k)`: a call of the method
  `op []` with the key as its one argument; except that in a position which
  [accepts `void`](#producing-void), it is defined as `a."op ?[]"(k)`, a call
  of the method `op ?[]`.
* The call `f(x, y)` is defined as `f."op ()"(x, y)`: a call of the method
  `op ()` with the same arguments.
* The construction `new C(x, y)` is defined as `C."op new"(x, y)`: a call of
  the class's own method `op new` with the same arguments (see
  [`new`](#construction-new)).

A [comparison](#comparison-operators),
[arithmetic](#arithmetic-operators), [bitwise](#bitwise-operators), or
[coercion](#the-coercion-operator-as) operator is defined by a
transformation too, as a call of a method of the
[intrinsics object](../runtime/intrinsics.md) and not of an operand (written
`intrinsics` here, though the transformation reaches the object without
looking up any variable): `a :==: b` is defined as
`intrinsics."infix :==:"(a, b)`, `a + b` as `intrinsics."infix +"(a, b)`,
`x as C` as `intrinsics."infix as"(x, C)`, `x instanceof C` as
`intrinsics."infix instanceof"(x, C)`, and each of the others likewise, its
method named `infix`, one space, and the operator. An arithmetic or bitwise operator's method calls the first
operand's method of the same operator (`op +`, `op **`, `op &`, and so on)
with the second; a comparison's compares the two as its section describes.

A [template](#templates) is defined by a transformation too, as a call of
the intrinsics object's method `interpolate`, with an array of the
template's literal pieces and then a record for each of its holes:
`` `a${x}b` `` is defined as `intrinsics.interpolate(["a", "b"], { value: x })`.

A [prefix operator](#prefix-operators) is defined by a
transformation too, as a call of a method of its operand, with no
arguments: `!a` is defined as `(a)."op !"()`, `~a` as `(a)."op ~"()`, `+a`
as `(a)."op +"()`, and `-a` as `(a)."op -"()`.

The [boolean operators](#boolean-operators) and the
[conditional operator](#the-conditional-operator) are defined as `if`s, and
`a?` as a call of `op !` on the test of whether `a` produces `void`, as
their sections describe. `break`, `continue`, and `return` are each a call
of the method `break` of a [breaker](../runtime/breaker.md), as the
[named blocks](#named-blocks-and-break) section describes.

The bracket form, the call, and the four prefix operators `!`, `~`, `+`,
and `-` are the
**operator forms**: the forms whose method is named for the form's
operator, where a getter call's and a method call's is named by the name
written after the `.`. The method of an
operator form is named `op`, one space, and the operator with nothing inside
it, which is how such methods are named and not a rule that derives a name
from a form: the name of each operator form's method is the one stated here.

A form means what its core form means, and the core form may always be
written out instead: `it.length` and `it."get length"()` are the same
method call. So everything a value responds to is a method of its type, and a
method is identified by its whole name. A type may have a getter and another
method whose names differ only by the `get `, and they are two methods: the
getter call `.hash` calls a method `get hash`, not the method `hash`, and the
method call `.length()` calls a method `length`, not the getter `get length`.
The transformations apply to a form as it is written, whatever its name: the
getter call `."get length"` calls a method `get get length`.

Where a value's type lacks the method, each of the three forms defined as a
method call reports that in its own words (see the
[runtime error catalog](./errors.md#runtime-error-catalog)); every other
error is the core form's.

### Getter calls, method calls, bracket forms, and calls

Each of these four forms (with the slice forms, a kind of bracket form)
follows an expression and applies to its value, the receiver. What each is
written with is an operator: the `.` of a method call or a getter call is
the **method call operator**, the `[...]` of a bracket form or a slice form
is the **compound-value access operator**, and the `(...)` of a call is the
**call operator**. These three, the binary operators (`??`, and the
[comparison](#comparison-operators), [boolean](#boolean-operators),
[arithmetic](#arithmetic-operators), [bitwise](#bitwise-operators), and
[coercion](#the-coercion-operator-as) operators: `:==:`, `==`, `&&`, `+`,
`&`, `as`, `instanceof`, and the rest), the `?` of the
[conditional operator](#the-conditional-operator), and the `?` of the
[presence test](#the--operator) are the **expression operators**: an
expression operator is what may follow an expression to go on with it.

* `.name(arguments)` is a **method call**. It applies a named method to the
  receiver, with zero or more arguments, each an expression or an argument
  spread (see [expressions](#expressions)), whose result may be any value
  (the method decides what it accepts): `it.hash(@fid1)`,
  `it.hash(it[@algorithm])`, `it.hash(...it[@args])`. Which
  methods a value has is a matter of its type: each type's page in the
  [data model](../data-model/README.md) chapter lists the methods the type
  has, and a method the receiver's type does not have is a runtime error. A
  trailing comma in the argument list is a syntax error.
* `.name` is a **getter call**, which stands for `."get name"()`: it
  retrieves a named property of the receiver itself, such as its length or
  its type, as the getter of that name yields it. A getter call whose getter
  the receiver's type does not have is a runtime error, and since a getter is
  a method of its own name, so is a method call with the same name:
  `.hash` without parentheses calls a getter no type has, and `.length()`
  calls a method `length`, which no type has either. In particular, `.name`
  is never a way to get at a record property; records are always accessed
  with the bracket form.
* `[key]` is the **bracket form**, which stands for `."op []"(key)`: it
  looks up an element or property by key or index, as the method `op []`
  does, so `it[1]` and `it."op []"(1)` are the same method call. The
  key is one expression, as a method's argument is (see
  [expressions](#expressions)): `it[@x]`, `it[2]`, `it[k]`, and
  `it[it[@n]]` are all well-formed. The brackets hold exactly one, so
  a spread argument is written in the method call: `it."op []"(...k)`.
  Which keys a value takes is a matter of its type, checked when the bracket
  form is applied: a key of the wrong type, such as the `float` in
  `it[1.5]` or a string on an array, is a runtime error, whether the key is
  a literal or the result of an expression.
* Where the bracket form stands in a position which
  [accepts `void`](#producing-void), it stands for `."op ?[]"(key)` instead:
  it gets what `."op []"(key)` does, from the same types, except that where
  the key or index does not exist, it produces `void` rather than failing,
  so that `??` gives a default (`it[@name] ?? "anonymous"`). A key of the
  wrong type is still an error. Which of the two methods a bracket form
  calls is decided by where it is written, and nothing else; `op ?[]` has no
  syntax of its own, and is called by name like any method
  (`it."op ?[]"(k)`).
* `[start..end]` and `[start..!end]` are the **slice forms**, which stand
  for `."op [..]"(start, end)` and `."op [..!]"(start, end)`: on an
  [array](../data-model/array.md), a [string](../data-model/string.md), or
  a [`blob`](../data-model/blob.md), each yields a value of the receiver's
  type holding its elements (code points, bytes) from index `start` through
  `end`, included with `..` and not included with `..!`. With no end
  (`[start..]`, `[start..!]`), the slice runs to the end of the value, and
  the method is called with the start alone; with no start (`[..end]`,
  `[..!end]`), the start is `0`. A slice with neither (`[..]`, `[..!]`)
  is a syntax error, since it would be the value itself. The start and the
  end are each one expression, which a `..`, a `..!`, or the `]` ends, so
  `it[n - 1..n + 1]` needs no parentheses; `..` and `..!` are each one
  token, and not operators, so an inclusive end which is a negation is
  written in parentheses (`it[0..(!x)]`). The start must be a non-negative
  `int`, and the end an `int` not less than the start; both ends are
  clamped to the length, as the [data model](../data-model/README.md#methods-of-each-type)
  defines them. A slice form is never in a position which
  [accepts `void`](#producing-void) on its own account: it has no form
  which produces `void`.

  A number does not take a `.` which another `.` directly follows: `0..3`
  is `0`, `..`, and `3`. The reason is that FVAL1 accepts both `1.` and
  `.5` as floats, so reading the longest number would take `x[0..3]` as
  `0.` and `.3` (a syntax error), `x[2..]` as `2.`, `.`, and `]` (a syntax
  error), and `x[0..n]` as `(0.).n`, which is no syntax error at all but a
  runtime error about `.n` on a `float`, located at something the program
  did not mean. The rule is one character of lookahead, which keeps the
  tokenizer simple. `...` always tokenizes as the ellipsis (the
  [spread](#expressions) token): in `1...2`, the number stops before the
  first `.`, since another `.` follows, and then `...` is read, so
  `x[1...2]` is a syntax error at the `...`.

  ```
  $ fvi --no-read --write-format=compact '[[10, 20, 30, 40][1..2], "abcdef"[2..!4], #0x[010203][1..], [1, 2, 3][..!2]]'
  [[20,30],"cd",#0x[0203],[1,2]]
  ```
* `(arguments)` is a **call**, which stands for `."op ()"(arguments)`: it
  calls the receiver, as the method `op ()` does, so `iota()` and
  `iota."op ()"()` are the same method call. The arguments are a method's:
  zero or more, each an expression, an argument spread, or an optional
  argument, with no trailing comma. An [`object`](../runtime/object.md) can be called exactly when it
  has the method `op ()`, and a [function](../runtime/function.md) is such
  an object; calling anything else is a runtime error. A call
  may follow any expression, and any of the four forms may follow it:
  `(f)(1)`, `it[@f](1)`, `f(1)(2)`, `f(1).length`. In a
  [top-level program](#top-level-programs) or a block, a `(` at the start
  of a line begins a new expression, as anything at the start of a line
  does, so a call's `(` is on the line of what it calls.
* In a method call and in a getter call, the `name` after the `.` is an
  identifier or a string literal, the quoted form a record key, a tag, or a
  symbol's name may also take: the string's content is the name, so
  `it."length"` is `it.length`, and the quoted form is how a name which
  is not an identifier, such as `op []` or `get length`, is written. It
  reaches only Flan's methods, never anything of the implementation's:
  `it."constructor"` is as much an error as `it.constructor`.

### Construction: `new`

`new <class>(<arguments>)` makes an instance of a class. It is a call of the
class's own method `op new` with the arguments, and stands for
`<class>."op new"(<arguments>)`, so `new Error(p)` and `Error."op new"(p)`
are the same method call. A [class](../runtime/class.md) is an object, and
`op new` is one of its methods, as a class's other methods are its own (its
static methods, in other languages' words).

* **The class** is a name, a variable's or a namespace's binding
  (`new Error(p)`, `Error` being in every program's
  [universal prelude](../runtime/imports.md#the-universal-prelude), or
  `new base.Error(p)`), or a
  parenthesized expression (`new (it[@cls])(p)`). A class reached any other
  way, such as by a getter call or the bracket form, is written in
  parentheses: `new a.b(1)` is a syntax error, since it would otherwise be
  unclear whether the `.b` belongs to the class or to what is made.
* **The arguments** are required, in parentheses even when there are none
  (`new X()`), and are any call's: expressions, argument spreads, optional
  arguments, and keyword arguments.
* **What follows** the `)` goes on with the new instance, as after any call:
  `new Error(p).problem` is `(new Error(p)).problem`.
* `new` is a reserved word.

Which classes make instances, and of what arguments, is a matter of the class
(see [construction](../runtime/class.md#construction)); today the one is
[`Error`](../runtime/error.md). A `new` of a class which makes none (the
abstract classes, the classes of the data types, and the classes of objects
only the system makes) is a runtime error, and so is a `new` of a value
which is not a class.

```
$ flan --eval 'new Error(#my.Oops@1 { x: 1 }).problem'
#my.Oops@1 {
  x: 1
}

$ flan --eval 'new Int(1)'
program:1:1-10: Cannot make an instance of class `Int` with `new`.
```

### The `void` wrangler

`a ?? b` is a **`void` wrangler**: it gives a program a value where an
expression may [produce none](#producing-void). `a` is evaluated first. If it
produces a value, that value is the result, and `b` is not evaluated.
Otherwise the result is what `b` produces, which may itself be `void`. The
expression after the `??` is the **alternative**.

* Only an expression which produces `void` yields to its alternative.
  `null` and `undefined` are values, as `false`, `0`, and an empty string
  are: `null ?? 1` is `null`.
* An error in `a` is an error of the whole expression, as anywhere: the
  alternative does not stand in for an expression which fails.
* A `void` wrangler may have several alternatives, `a ?? b ?? c`, which means
  `a ?? (b ?? c)`: the operands are evaluated left to right up to the first
  which produces a value, and none after it.
* A getter call, a method call, a bracket form, or a call applies to the
  operand it follows, and binds tighter than `??`: `a.b ?? c.d` is
  `(a.b) ?? (c.d)`, and `a ?? b.length` is `a ?? (b.length)`. One which
  applies to the whole `void` wrangler follows it in parentheses:
  `(a ?? b).length`.
* `??` has no precedence with any other binary operator: an expression which
  has `??` and a [comparison operator](#comparison-operators) together, with
  no parentheses to say which operands each takes, is a syntax error.
  `(a ?? b) :==: c` and `a ?? (b :==: c)` each say which.
* A `void` wrangler is an expression like any other, wherever an expression
  is: at the top level, as an array element, a record value, a hole count, or
  a pickle's payload, as an argument or a bracket form's key, as the
  operand of a spread (`...a ?? b` spreads `a ?? b`), and in parentheses,
  which is where a key position of a literal takes it, as it takes any
  expression.
* `void` as an expression produces `void`, so `void ?? 1` is `1`.
  As an array element or a record entry's value, though, `void` is the
  literal's hole or absent entry, so `[void ?? 1]` is a syntax error: there,
  an operand that may produce `void` goes in parentheses.

```
$ fvi --no-read --write-format=compact 'stdout.iota.name ?? "(unnamed)"; iota().name ?? "(unnamed)"'
"stdout"
"(unnamed)"

$ fvi --no-read --write-format=compact 'null ?? 1; iota().name ?? iota().name ?? 3; (iota().name ?? [1, 2]).length'
null
3
2

$ fvi --no-read --write-format=compact '"a" ?? stdout.printStr("not printed\n")'
"a"

$ fvi --no-read 'iota().name ?? [1][5]'
program:1:16-21: Index 5 out of range (length 1).
```

A `void` wrangler's result does not say which operand it came from: when the
first operand may produce a value equal to the alternative, the result is
the same either way. A program which needs to know whether there was a value
uses an alternative that no result can be equal to. An
[`iota`](../runtime/iota.md) is such a thing, being equal only to itself: the
program makes one, keeps it with a
[`const` declaration](#const-declarations), gives it as the alternative, and
then asks whether the result is equal to it, with the
[comparison operator](#comparison-operators) `:==:`.

```
$ fvi --no-read --write-format=compact 'const none = iota()
const found = iota().name ?? none
found :==: none
const other = stdout.iota.name ?? none
other :==: none'
true
false
```

### The `?` operator

`a?`, "has a value", is the **presence test**, written after its operand,
which tells whether the operand produces a value: it evaluates `a`, fully,
and its result is `true` if `a` produced a value, or `false` if it
produced [none](#producing-void), the value itself being discarded. It is
a test of presence where a [`void` wrangler](#the-void-wrangler) would not
do, as for an optional parameter whose being given matters, not only its
value (`if (x?) { ... }`). The `?` asks its question after what it asks
about; a `?` *before* a name marks one that may be `void`, as an
[optional parameter](#functions) (`fn (?x)`) is.

* `a?` is defined as `IsVoid(a)."op !"()`: a call of `op !` on what an
  `IsVoid` of the operand produces, an AST node which has no syntax of its
  own and produces `true` when its expression produces `void` (see the
  [Flan AST types](./ast.md#isvoid)).
* An error in `a` is an error of the whole expression, as anywhere, and so
  is a reference to an unbound variable: `?` tells about a value, not about
  a name.
* The test applies to the whole operand before it, with its getter calls,
  method calls, bracket forms, and calls: `a.b[0]?` tests `a.b[0]`. A
  prefix operator applies to the test, as to any operand: `!a?` is
  `!(a?)`, "`a` has no value". The test binds tighter than every binary
  operator, belongs to no [cluster](#operator-clusters), and stands
  directly before a `??` only in parentheses (`a?` always produces a
  value).
* The test ends its operand: a `.`, `[`, or `(` directly after it is a
  syntax error, since `x?.y` would call `y` on the test's `boolean` (and is
  not JavaScript's `?.`). Write `(x?).y` for that.
* After an operand, a `?` is the [conditional
  operator](#the-conditional-operator)'s when the token after it can begin
  an operand (a word, a number, a string, a symbol, a `(`, `[`, `{`, or
  `#`, or a prefix operator), and otherwise the test. So `a ? 1 : 2` and
  `a ? -1 : 1` are conditionals, and `a? && b`, `a? == true`, and
  `a? ? 1 : 2` begin with a test. In a list of statements, a `?` at the end
  of a line is the test, since a conditional is on one line.
* `??` is one token, so the test of a test is written `(a?)?` or `a? ?`,
  and `a??` is the start of a `void` wrangler.
* As an array element or a record entry's value, the word `void` alone is
  a hole or an absent entry, which the literal's syntax reads first, so the
  test of `void` there is written `(void)?`: `[(void)?]` is `[false]`.

```
$ fvi --no-read --write-format=compact '[1?, (void)?, stdout.printStr("printed\n")?, (void?)?]
fn f(?x) { if (x?) { return x }; return @none }
[f(1), f()]'
printed
[true,false,false,true]
[1,@none]
```

### Comparison operators

There are fourteen **comparison operators**, in two groups of seven. Each
is defined as a call of the [intrinsics object](../runtime/intrinsics.md)'s
[comparison method](../runtime/comparison.md) named `infix`, one space, and
the operator, with the two operands as its arguments. The seven
**inter-type** operators, each written between two colons, compare any two
values, of one type or of two, and are never an error for the types of their
operands; the seven **intra-type** operators, written without colons, compare
two values of one type, and two values of different types (or two `quant`s
of different units) are an error. Past that check at the top, the two groups
compare alike, but for `float`s and `quant`s, as
[the data model](../data-model/README.md#the-intra-type-comparisons) and
[the comparisons' page](../runtime/comparison.md) say.

The inter-type operators:

* `a :==: b` is defined as `intrinsics."infix :==:"(a, b)`: `true` if the two
  values are [equal](../data-model/README.md#equality), and `false` if not.
* `a :!=: b` is defined as `intrinsics."infix :!=:"(a, b)`: the opposite.
* `a :<: b` is defined as `intrinsics."infix :<:"(a, b)`: `true` if `a` is
  before `b` in the [order](../data-model/README.md#order) of all values, and
  `false` if not.
* `a :<=: b` is defined as `intrinsics."infix :<=:"(a, b)`: `true` if `a` is
  before `b` or equal to it.
* `a :>: b` is defined as `intrinsics."infix :>:"(a, b)`: `true` if `a` is after
  `b`.
* `a :>=: b` is defined as `intrinsics."infix :>=:"(a, b)`: `true` if `a` is
  after `b` or equal to it.
* `a :<=>: b` is defined as `intrinsics."infix :<=>:"(a, b)`. This is the
  **trinary compare operator**, which says which of the three holds, as a
  symbol: `@"<"` if `a` is before `b`, `@"=="` if the two are equal, and `@">"`
  if `a` is after `b`.

The two operands may be any two values, of one type or of two. Values of
different types are not equal, and are ordered by the names of their types:
`1 :==: 1.` is `false`, and `1. :<: 1` is `true`, `float` being before
`int`. The comparisons' page says the rest of what they do.

The intra-type operators:

* `a == b` is defined as `intrinsics."infix =="(a, b)`: `true` if the two
  values, which must be of one type, are [equal by the intra-type
  comparison](../data-model/README.md#the-intra-type-comparisons), and
  `false` if not.
* `a != b` is defined as `intrinsics."infix !="(a, b)`: the opposite.
* `a < b` is defined as `intrinsics."infix <"(a, b)`: `true` if `a` is before
  `b` in the [intra-type order](../data-model/README.md#the-intra-type-comparisons),
  and `false` if not.
* `a <= b` is defined as `intrinsics."infix <="(a, b)`: `true` if `a` is before
  `b` or equal to it.
* `a > b` is defined as `intrinsics."infix >"(a, b)`: `true` if `a` is after
  `b`.
* `a >= b` is defined as `intrinsics."infix >="(a, b)`: `true` if `a` is after
  `b` or equal to it.
* `a <=> b` is defined as `intrinsics."infix <=>"(a, b)`. This is the
  **quaternary compare operator**, which says which of four holds: `@"<"` if `a`
  is before `b`, `@"=="` if the two are equal, `@">"` if `a` is after `b`, and,
  if the two are unordered, [`void`](#producing-void).

So `1 == 1` is `true`, `1 == 1.` is a runtime error, `[1] < [1, 2]` is
`true`, and `nan == nan` is `false`, where `nan :==: nan` is `true` (as is
`[nan] == [nan]`: inside an array, a `nan` compares as the inter-type
operators compare it). Two values of one type may be unordered, which only a
`nan`, alone or as a `quant`'s value, brings about: each of `<`, `<=`, `>`,
and `>=` is then `false`, and `<=>` produces `void`. Since a
comparison and a `??` together need parentheses (below), a default for the
unordered case is written `(a <=> b) ?? @unordered`.

What follows holds for all fourteen:

* The operator calls the intrinsics object's method directly, without
  looking up any variable: not `intrinsics`, nor any other. So what a
  program binds has no bearing on what an operator does, and an operator
  adds no [variable](#evaluation) to the expression it is in.
* The comparison operators are one cluster of operators, those of both
  groups and the trinary and quaternary compare operators among them, and
  they do not chain: an expression has at most one of them outside
  parentheses, so `a :==: b :==: c`, `a :<: b :<: c`, `a :<=>: b :==: c`,
  `a == b :==: c`, and `a < b < c` are syntax errors, and
  `(a :==: b) :!=: c` says which comparison is an operand of the other.
* A comparison may be an operand of a
  [boolean operator](#boolean-operators) as it stands, binding tighter:
  `a == b && c < d`. With an operator of any other cluster, such as `??`,
  the operator of the [`void` wrangler](#the-void-wrangler), it needs
  parentheses (see [operator clusters](#operator-clusters)).
* A getter call, a method call, a bracket form, or a call applies to the
  operand it follows, and binds tighter than a comparison operator:
  `a.b :==: c[0]` is `(a.b) :==: (c[0])`. One which applies to the result
  follows the comparison in parentheses: `(a :==: b).type`.
* Each operator is one token, with nothing between its characters; the
  whitespace around it is optional, so `a:==:b` is `a :==: b`,
  `a:<=>:b` is `a :<=>: b`, `a==b` is `a == b`, and `a<b` is `a < b`. The
  `=` of a
  [`const` declaration](#const-declarations) is a token of its own, so
  `const a = b == c` declares `a` as whether `b` and `c` are equal.
* A comparison is an expression like any other, wherever an expression is,
  as a [`void` wrangler](#the-void-wrangler) is.
* An operand which [produces `void`](#producing-void) is a runtime error, the
  one for an argument of a call, which it is.

```
$ fvi --no-read --write-format=compact '1 :==: 1; 1 :==: 1.; 1 :!=: 1.; [1, "a"] :==: [1, "a"]; nan :==: nan'
true
false
true
true
true

$ fvi --no-read --write-format=compact 'const a = { b: [1, 2] }
a[@b].length :==: 2
(a[@b][0] :==: 1) :!=: false
[1 :==: 1, 2:!=:2]'
true
true
[true,false]

$ fvi --no-read --write-format=compact '[1 :<: 2, 2 :<=: 2, 1 :>: 2, 1 :>=: 2]
[1 :<=>: 2, 2 :<=>: 2, 3 :<=>: 2]
"a" :<: "b"
[1] :<: [1, 0]
1. :<: 1
nan :<=>: nan
-0. :<=>: 0.'
[true,true,false,false]
[@"<",@"==",@">"]
true
true
true
@"=="
@"<"

$ fvi --no-read --write-format=compact '[1 == 1, 1 != 1, "a" == "b", nan == nan, nan != nan, -0. == 0.]
const yes = 1 == 1
yes'
[true,false,false,false,true,true]
true

$ fvi --no-read --write-format=compact '[1 < 2, 2 <= 2, 1 > 2, 1 >= 2]
[1 <=> 2, 2 <=> 2, 3 <=> 2]
"a" < "b"
[1, 2] < [1, 3]
nan < 1.
nan >= 1.
(nan <=> 1.) ?? @unordered
(1. <=> 2.) ?? @unordered'
[true,true,false,false]
[@"<",@"==",@">"]
true
true
false
false
@unordered
@"<"

$ fvi --no-read '1 == 1.'
program:1:1-7: Cannot compare values of different types: `int`, `float`.

$ fvi --no-read --write-format=compact '[1] < [1, 2]; [1, 2] == []; [nan] == [nan]'
true
false
true

$ fvi --no-read '#quant[m: 1] < #quant[s: 2]'
program:1:1-27: Cannot compare quants of different units: `m`, `s`.

$ fvi --no-read '1 :==: 2 :==: false'
program:1:10: Cannot chain comparison operators.

$ fvi --no-read 'iota().name ?? 1 :==: 1'
program:1:18: Cannot mix `??` with `:==:` without parentheses.

$ fvi --no-read '1 :==: [1][5]'
program:1:8-13: Index 5 out of range (length 1).
```

An error from the function, or from the second operand, names the call by
the operator and the second operand, which follow the first operand as an
argument list follows a function.

### Arithmetic operators

There are six **arithmetic operators**, each written between two
expressions, its operands, and each defined as a call of a method of the
intrinsics object (see
[core syntax and transformations](#core-syntax-and-transformations)), which
calls the first operand's method named `op`, one space, and the operator,
with the second operand:

* `a + b` is defined as `intrinsics."infix +"(a, b)`, which is
  `(a)."op +"(b)`: the sum.
* `a - b` is defined as `intrinsics."infix -"(a, b)`, which is
  `(a)."op -"(b)`: the difference.
* `a * b` is defined as `intrinsics."infix *"(a, b)`, which is
  `(a)."op *"(b)`: the product.
* `a / b` is defined as `intrinsics."infix /"(a, b)`, which is
  `(a)."op /"(b)`: the quotient. On two `int`s it is truncated toward
  zero, so `7 / 2` is `3` and `-7 / 2` is `-3`, and a divisor of zero is a
  runtime error.
* `a % b` is defined as `intrinsics."infix %"(a, b)`, which is
  `(a)."op %"(b)`: the remainder, as JS's `%` gives it, so it has the sign
  of `a`: `7 % 2` is `1`, `-7 % 2` is `-1`, and `7 % -2` is `1`. On two
  `int`s a divisor of zero is a runtime error, as for `/`.
* `a ** b` is defined as `intrinsics."infix **"(a, b)`, which is
  `(a)."op **"(b)`: `a` raised to the power `b`. On two `int`s, `0 ** 0` is
  `1`, and a negative exponent is a runtime error, since an `int` cannot
  hold the result.

`int` and `float` have the methods (see [`int`](../data-model/int.md#methods)
and [`float`](../data-model/float.md#methods)). The two operands must be of
one type: an `int` and a `float`, or either with a value of another type,
are a runtime error (``Cannot add values of different types: `int`,
`float`.``), and a first operand whose type has no such method is the
runtime error of a method call of a method its type does not have. On
`int`s, a result too large is a runtime error, as a literal too large is a
syntax error (see [limits](../limits.md)). On `float`s, the operators follow
IEEE 754, as JS's do, so nothing is an error: dividing by zero gives an
infinity or `nan` (and a remainder by zero, `nan`), a result too large gives
an infinity, `-0.` is kept, and `**` takes any exponent (`2. ** -1.` is
`0.5`).

* `**` binds tightest, then `*`, `/`, and `%`, then `+` and `-`. Operators
  of one level join from the left, but `**` joins from the right:
  `1 + 2 * 3` is `7`, `10 - 3 - 2` is `5`, `8 / 2 * 3` is `12`,
  `1 + 7 % 4` is `4`, `2 * 3 ** 2` is `18`, and
  `2 ** 3 ** 2` is `2 ** 9`, `512`. Parentheses group otherwise:
  `(1 + 2) * 3` is `9`.
* The base of `**` (its first operand) cannot begin with a sign or a prefix
  operator, outside parentheses: `-2 ** 2`, `+2 ** 2`, `-a ** 2`, and
  `!a ** b` are syntax errors, since `-2 ** 2` reads as the negation of
  `2 ** 2` but, the prefix operator binding tighter, would be `(-2) ** 2`.
  Write `(-2) ** 2` or `-(2 ** 2)`, whichever is meant. An exponent may
  begin with a sign: `2 ** -a` is `2 ** (-a)`.
* The six are one cluster of operators (see
  [operator clusters](#operator-clusters)), so `a + b == c` and
  `a ?? b + c` are syntax errors, written `(a + b) == c` and
  `a ?? (b + c)`.
* A getter call, a method call, a bracket form, or a call applies to the
  operand it follows, and a prefix operator to the operand after it, both
  binding tighter than an arithmetic operator: `-a * b[0]` is
  `(-a) * (b[0])` (and, as above, `-a ** b` is a syntax error).
* Each operator is one token, and the whitespace around it is optional. A
  `+` or `-` directly after something that ends an operand (a name, a
  literal, or a closing `)`, `]`, or `}`) is the binary operator, even
  directly before a number: `x-1`, `x -1`, `1-2`, and `x +1` are each a sum
  or a difference, never an operand and then a signed number. Anywhere else
  it is a number's sign or a prefix operator, as before: `1 - -1` is `2`, and
  `[1, -2]` holds `-2`. Two `*` together are the one token `**`. Since `//`
  and `/*` begin comments, a `/` directly
  followed by `/` or `*` is no operator: `a // b` is `a` and a comment.
* An arithmetic expression is an expression like any other, wherever an
  expression is.
* An operand which [produces `void`](#producing-void) is a runtime error, the
  one for an argument of a call, which it is.

```
$ fvi --no-read --write-format=compact '[1 + 2, 5 - 7, 6 * 7, 7 / 2, -7 / 2, -7 % 2]'
[3,-2,42,3,-3,-1]

$ fvi --no-read --write-format=compact '[1 + 2 * 3, (1 + 2) * 3, 10 - 3 - 2, 1-1, 1 - -1]'
[7,9,5,0,2]

$ fvi --no-read '1 / 0'
program:1:1-5: Division by zero.

$ fvi --no-read '1 + 2 == 3'
program:1:7: Cannot mix `+` with `==` without parentheses.
```

### Boolean operators

There are two **boolean operators**, `&&` (and) and `||` (or), each written
between two expressions, its operands. Unlike the other binary operators,
they are not calls: each is defined as an [`if`](#if), so that the right
operand is evaluated only when it decides the result, and both operands
must be `boolean`s:

* `a && b` is `if (a) { => if (b) { => true } else { => false } } else {
  => false }`: `true` if both are, without evaluating `b` if `a` is
  `false`.
* `a || b` is `if (a) { => true } else { => if (b) { => true } else { =>
  false } }`: `true` if either is, without evaluating `b` if `a` is
  `true`.

So the result is always a `boolean`, and an operand of another type, on
either side, is the `if` test's error, located at that operand. Unlike
JavaScript's, the operators do not produce an operand's value: Flan has no
truthiness.

```
$ fvi --no-read --write-format=compact '[true && false, (1 == 1) && (2 < 3), false || !false, false && ((1 / 0) == 1)]'
[false,true,true,false]
$ fvi --no-read 'true && 5'
program:1:9: If test must be a value of type `boolean`; got `int`.
```

`&&` binds tighter than `||`, and each joins from the left: `a || b && c`
is `a || (b && c)`. The comparison operators bind tighter than both, and
may be their operands as they stand (see
[operator clusters](#operator-clusters)).

### The conditional operator

The **conditional operator** is written `<test> ? <then> : <else>`. Like the
boolean operators, it is not a call: it is defined as an [`if`](#if),
`if (<test>) { => <then> } else { => <else> }`, so that only the part the
test chooses is evaluated, and the test must be a `boolean` (an operand of
another type is the `if` test's error, located at the test). Unlike the
boolean operators, the result is whatever the chosen part produces, a value
of any type or `void`.

```
$ fvi --no-read --write-format=compact '[true ? 1 : 2, false ? 1 : 2, false ? [][9] : @fine]'
[1,2,@fine]
$ fvi --no-read '1 ? 2 : 3'
program:1:1: If test must be a value of type `boolean`; got `int`.
```

It binds loosest of all the operators: the test is a whole expression of any
operators (`(a + b) > c ? a : b`, and `a ?? b ? c : d` is `(a ?? b) ? c :
d`), and so are the other two parts, which makes conditionals join from the
right: `a ? b : c ? d : e` is `a ? b : (c ? d : e)`, and `a ? b ? c : d : e`
is `a ? (b ? c : d) : e`. As the operand of an operator, a conditional goes
in parentheses: `(a ? b : c) + 1`. A [keyword form](#keyword-forms) is none
of its three parts except in parentheses.

`:` begins the tokens of the comparison operators that start with it
(`:<:`, `:==:`, and the like), and the longest token is read: write a space
after the `:` in `a ? b : <...>` should anything after it begin so. A `?`
after an operand is the conditional's when what follows it can begin an
operand, and otherwise the [presence test](#the--operator): `a ? b? : c`
is a conditional whose second part is `b?`, and `a? ? b : c` one whose
test is `a?`. As for
every operator, the line-break rule of
[top-level programs](#top-level-programs) holds: in a list of statements,
outside parentheses, a conditional is on one line.

### Bitwise operators

There are five **bitwise operators**, each written between two expressions,
its operands, and each defined, as an arithmetic operator is, as a call of a
method of the intrinsics object, which calls the first operand's method
named `op`, one space, and the operator, with the second operand:

* `a << b` is defined as `intrinsics."infix <<"(a, b)`, which is
  `(a)."op <<"(b)`: `a` shifted left by `b` bits, so `a` times two to the
  power `b`.
* `a >> b` is defined as `intrinsics."infix >>"(a, b)`, which is
  `(a)."op >>"(b)`: `a` shifted right by `b` bits, so the quotient by two to
  the power `b` rounded toward negative infinity (`-5 >> 1` is `-3`).
* `a & b` is defined as `intrinsics."infix &"(a, b)`, which is
  `(a)."op &"(b)`: the bitwise "and".
* `a ^ b` is defined as `intrinsics."infix ^"(a, b)`, which is
  `(a)."op ^"(b)`: the bitwise "exclusive or".
* `a | b` is defined as `intrinsics."infix |"(a, b)`, which is
  `(a)."op |"(b)`: the bitwise "or".

`int` has the methods (see [`int`](../data-model/int.md#methods)), and they
work as JS's on `bigint`s do: an `int` is read as an unbounded two's
complement, so `-8 & 7` is `0` and `-1 ^ 5` is `-6`; a negative amount
shifts the other way (`1 << -1` is `0`). There is no `>>>`, which has no
meaning on unbounded numbers. A second operand of another type is a runtime
error (``Cannot bitwise-and values of different types: `int`, `float`.``,
and "shift", "bitwise-or", and "bitwise-xor" likewise), and a left shift
whose result would be too large is the runtime error for an `int` too large,
before anything is computed. The prefix operator `~`, the bitwise "not",
is a [prefix operator](#prefix-operators).

`<<` and `>>` bind tightest, then `&`, then `^`, then `|`, as in JS, and
operators of one level join from the left: `1 | 2 ^ 3 & 4 << 1` is
`1 | (2 ^ (3 & (4 << 1)))`. The five are one cluster of operators (see
[operator clusters](#operator-clusters)), so JS's surprise `a & b == c`
(which is `a & (b == c)` there) is a syntax error, written `(a & b) == c`.
Each operator is one token, the longest that matches: `a&&b` is `&&`, and
`a<<b` is `<<`.

```
$ fvi --no-read --write-format=compact '[12 & 10, 12 | 10, 12 ^ 10, 1 << 4, -5 >> 1, ~5]'
[8,14,6,16,-3,-6]

$ fvi --no-read '1 & 2 == 2'
program:1:7: Cannot mix `&` with `==` without parentheses.
```

### The coercion operator `as`

The **coercion operator** `as`, written between two expressions as
`x as C`, converts a value to a [class](../runtime/class.md): `C` is a class
(a `Class` object), such as `Float` or `OutputStream`, which a program
reaches through [`core:base`](../runtime/imports.md). The data types'
classes, and `Object`, are in every program's
[universal prelude](../runtime/imports.md#the-universal-prelude), so a
program names them with no import (`x as Float`); another class, such as
`OutputStream`, it imports. A data type's class stands for its type:
`x as Float` converts to a `float`. It is
defined, as an arithmetic operator is, as a call of a method of the
intrinsics object: `x as C` is `intrinsics."infix as"(x, C)`, which works by
this protocol:

1. A value which is already an instance of `C` (of it or a class under it)
   is the result itself: `5 as Int` is `5`.
2. Otherwise the value's own side converts it: its method `op as`, if its
   type has one, called with `C`. A result other than `void` is the answer;
   `void` is no answer.
3. Otherwise the target's side: the class's method `op as from`, if it has
   one, called with the value. Again, `void` is no answer.
4. With no answer from either side, it is a runtime error naming both
   (``Cannot convert a value of type `string` to class `Int`.``).

An answer which is not an instance of `C` is a runtime error, as is a `C`
which is not a class. A `symbol` (`x as @float`, the form `as` took before
every value had a class) is a runtime error which names the class to write
instead (``Cannot use `as` with the symbol `@float`: write `as Float`.``). A
side which has a conversion but cannot make it for this value says why, in
its own error. The built-in conversions are between `int` and `float`, both
exact: a `float` converts to an `int` only if it is finite and integral
(so a lossy conversion is spelled out, as `x.round() as Int`), and an
`int` converts to a `float` only if a `float` holds it exactly (see the
[`int`](../data-model/int.md) and [`float`](../data-model/float.md)
pages), and between arrays and the types whose elements or entries an
array can hold (see [spreads and `as`](#spreads-and-as)). Converting between
text and numbers is not coercion, and `as` does not do it.

`as` is its own cluster of operators (see
[operator clusters](#operator-clusters)), so `x as Int + 1` is a syntax
error, written `(x as Int) + 1`; a chain of `as` joins from the left
(`x as Int as Float` is `(x as Int) as Float`). The word `as` is
reserved, and is no operand.

```
$ fvi --no-read --write-format=compact '[5 as Float, 4.0 as Int, 1.5 as Float, (2 as Float) / 4.0]'
[5.,4,1.5,0.5]

$ fvi --no-read '1.5 as Int'
program:1:1-10: Cannot convert a `float` to `int`: it is not integral.

$ fvi --no-read '"5" as Int'
program:1:1-10: Cannot convert a value of type `string` to class `Int`.
```

#### Spreads and `as`

A spread converts by `as`. An array literal's spread and an argument
spread take an `array` as it is, and convert a value of any other type to
one, as `value as Array` would; a record literal's spread and a keyword
spread take a `record` as it is, and convert anything else to one, as
`value as Record` would. The conversion is the spread's own: a spread
`...x` desugars to a call of the intrinsics object's `infix as`,
`intrinsics."infix as"(x, intrinsics.Array)` (or `intrinsics.Record`), whose result is what the
desugaring's `concat`, `overlay`, or call takes (see
[the AST page](./ast.md#from-text-to-nodes)), so the conversion is governed
by the intrinsics, as the operators are. A spread of a literal array (or,
for a record spread, a literal record) is taken as it is, with no call.
The methods themselves convert nothing: `concat` takes arrays and `overlay`
takes records, and anything else is their argument's type error. A value
which does not convert is the conversion's runtime error, located at the
spread's expression. The built-in conversions these use are:

* `string as Array`: the string's code points, each a one-code-point
  `string`, as `[i]` and `forEach` give them (a lone surrogate is one).
* `blob as Array`: the blob's bytes, each an `int`.
* `record as Array`: the record's properties, in key order, each a record
  `{ key: <symbol>, value: <value> }`.

And back, each exact, an element which does not fit (a hole included)
being a runtime error that says which and why:

* `array as String`: every element a one-code-point `string`, joined.
* `array as Blob`: every element an `int` from 0 through 255.
* `array as Record`: every element a record of exactly the two properties
  `key`, a `symbol`, and `value`, no two elements with the same key.

```
$ fvi --no-read --write-format=compact '[..."a😀b", ...#0x[01ff]]'
["a","😀","b",1,255]

$ fvi --no-read --write-format=compact '[...{ b: 2, a: 1 }]'
[{key:@a,value:1},{key:@b,value:2}]

$ fvi --no-read --write-format=compact '{ ...[{ key: @x, value: 1 }], y: 2 }'
{x:1,y:2}

$ fvi --no-read --write-format=compact '[..."abc"].map(fn (i, c) => (i == 1) ? "B" : c) as String'
"aBc"

$ fvi --no-read '[...5]'
program:1:5: Cannot convert a value of type `int` to class `Array`.
```

### The instance-test operator `instanceof`

The **instance-test operator** `instanceof`, written between two expressions
as `x instanceof C`, says whether a value is an instance of a
[class](../runtime/class.md): whether its class is `C` or a class under it,
a [`boolean`](../data-model/boolean.md). Every value has a class, so any
value may be tested: `1 instanceof Int`, `1 instanceof Value`, and
`1 instanceof Base` are `true`, and `1 instanceof Object` is `false`. It is
defined, as `as` is, as a call of a method of the intrinsics object:
`x instanceof C` is `intrinsics."infix instanceof"(x, C)`, which calls the
class's own method `op instanceof from` with the value, the class being
the side which answers (as a class's `op as from` is `as`'s other side).
A `C` which is not a class is a runtime error
(``Cannot use `instanceof` with a value of type `int`: it is not a
class.``), located at `C`.

`instanceof` is a [comparison operator](#comparison-operators) in its
cluster: comparisons do not chain, so `x instanceof C == true` is a syntax
error, written `(x instanceof C) == true`; and a comparison is an operand of
`&&` and `||` as it stands. A [prefix operator](#prefix-operators)'s form as
its left operand must be in parentheses: `!x instanceof C` would be
`(!x) instanceof C`, a test of a `boolean`, where `!(x instanceof C)` is
what was most likely meant, so it is a syntax error, as mixing operators is.
The word `instanceof` is reserved, and is no operand.

```
$ fvi --no-read --write-format=compact '[1 instanceof Int, 1 instanceof Value, 1 instanceof Object, stdout instanceof Object]'
[true,true,false,true]

$ fvi --no-read '!true instanceof Boolean'
program:1:7: Cannot mix `!` with `instanceof` without parentheses.
```

### Prefix operators

There are four **prefix operators**, each written before an expression, its
**operand**, and each defined as a call, with no arguments, of a method of
the operand named `op`, one space, and the operator (see
[core syntax and transformations](#core-syntax-and-transformations)). (The
test of whether an expression has a value is written after it; see
[the `?` operator](#the--operator).)

* `!a` is defined as `(a)."op !"()`. On a `boolean`, it is the logical "not"
  (see [`boolean`](../data-model/boolean.md#methods)).
* `~a` is defined as `(a)."op ~"()`. On an `int`, it is the bitwise "not",
  the ones' complement (see [`int`](../data-model/int.md#methods)).
* `+a` is defined as `(a)."op +"()`. On an `int` or a `float`, it is the
  value itself (see [`int`](../data-model/int.md#methods) and
  [`float`](../data-model/float.md#methods)).
* `-a` is defined as `(a)."op -"()`. On an `int` or a `float`, it is the
  negation (see [`int`](../data-model/int.md#methods) and
  [`float`](../data-model/float.md#methods)).

No other type has any of these methods, so `!1`, `~true`, and `-"a"` are
runtime errors, of a method call of a method the receiver's type does not
have.

* The operand is what a binary operator takes as an operand: a variable, a
  literal, or a parenthesized expression, with the getter calls, method
  calls, bracket forms, and calls which follow it; or another prefix
  operator and its operand. So a prefix operator applies to what follows it
  up to a binary operator or the end of the expression: `!a.b` is `!(a.b)`,
  `~a[0]` is `~(a[0])`, and `!f(x)` is `!(f(x))`. One which applies to less
  of it is written with that in parentheses: `(!a).type`.
* A prefix operator is part of an operand, not a binary operator, and binds
  tighter than every binary operator: `!a == b` is `(!a) == b`. So in an
  expression, the getter calls, method calls, bracket forms, and calls apply
  first, then the prefix operators, from the one nearest its operand
  outward, and the binary operators last. A prefix operator belongs to no
  [cluster](#operator-clusters), and it needs no parentheses beside a binary
  operator but `??` (below). One
  which applies to a comparison or a `void` wrangler takes it in
  parentheses: `!(a == b)`, `!(a ?? b)`.
* A prefix operator's form directly before a `??` is a syntax error, since
  it reads as what it is not: `!a ?? b` would be `(!a) ?? b`, whose
  alternative is never used (`!a` produces a value or is an error). It is
  written `!(a ?? b)`, or, for the other meaning, `(!a) ?? b`. After a `??`
  the form stands as it is: `a ?? !b`.
* Prefix operators may be repeated and mixed, each applying to the operand
  after it: `!!a` is `!(!a)`, `!~a` is `!(~a)`, and `-~a` is `-(~a)`.
* Each operator is one token, and whitespace and comments may stand between
  it and its operand: `! a` is `!a`. `!=` is one token, a comparison
  operator, so a `!` directly followed by `=` is never a prefix operator:
  `a !=b` is `a != b`, and `! = b` is a syntax error. A prefix operator
  stands only before an operand: `a!` and `a ~ b` are syntax errors. A `+`
  or `-` after an operand is the binary
  [arithmetic operator](#arithmetic-operators), so `a - b`, `a -1`, and
  `a-1` are each a difference.
* A `+` or `-` directly before a number (before a digit, a `.` and a digit,
  or the word `infinity` or `nan`), where no operand comes before it, is the
  number's sign, part of its token as in FVAL1, and any other `+` or `-` not
  after an operand is a prefix operator. So `-1`,
  `+1.5`, `-.5`, and `-infinity` are literals (`+1` is the `int` `1`), and
  `-nan` is an invalid number, as in FVAL1 (see
  [`int`](../data-model/int.md#fval1-syntax) and
  [`float`](../data-model/float.md#fval1-syntax)). The `-` of `- 1`, `-x`,
  and `-(1)` is the operator, and so is the first `-` of `--1` and of
  `- -1`, applied to the literal `-1`, as `~` is in `~-1`. The sign and the
  operator make the same value (`- 1` is `-1`), but differ in what follows
  them: in `-1 .type`, the getter call applies to the literal `-1`, and is
  `@int`, while in `-x.type` the operator applies to `x.type`, a `symbol`,
  which has no `op -`. (`-1.type` is one token, an invalid number, as
  `1.type` is.)
* A prefix operator's form is an expression like any other, wherever an
  expression is, as a [`void` wrangler](#the-void-wrangler) is.
* An operand which [produces `void`](#producing-void) is a runtime error, the
  one for the receiver of a method call, which it is.

```
$ fvi --no-read --write-format=compact '!true; !false; [~0, ~5, ~-1, ~~5]'
false
true
[-1,-6,0,5]

$ fvi --no-read --write-format=compact '[-1, - 1, --1, +1, -+1, -~1, -.5, - 0., -infinity, +infinity]'
[-1,-1,1,1,-1,2,-0.5,-0.,-infinity,infinity]

$ fvi --no-read --write-format=compact 'const x = 5; [-x, +x, - -x, -[x][0]]; -1 .type'
[-5,5,5,-5]
@int

$ fvi '-it.type' <<<'5'
stdin: program:1:1-8: Cannot call `."op -"()` on a value of type `symbol`.

$ fvi --no-read --write-format=compact '!true == false; ~[1, 2].length; !(1 == 2); !(iota().name ?? false)'
true
-3
true
true

$ fvi --no-read '!1'
program:1:1-2: Cannot call `."op !"()` on a value of type `int`.

$ fvi --no-read '!iota().name'
program:1:1-12: Cannot use an expression which produces `void` as the receiver of a method call.

$ fvi --no-read '!iota().name ?? true'
program:1:14: Cannot mix `!` with `??` without parentheses.
```

### Templates

A **template** is a string with **holes** in it, each holding an
expression whose value is rendered as text there. A template is written in
backticks, `` `n is ${n}` ``, and is an expression whose value is a
`string`. Its text is **raw**: there are no backslash escapes, and a `\` or
a `"` stands for itself. The one special character is `$`, which begins a
hole.

A **single-line template** is between single backticks, on one line, and
cannot hold a backtick (which would close it) or a line break. Two
backticks alone are the empty template. A **multi-line template** opens
with a run of three or more backticks, which ends its line, and its lines
are laid out as a
[multi-line string](../data-model/string.md#multi-line-strings)'s are: they
run through the closing line, the first which begins, after its spaces and
tabs, with a run of backticks as long as the opening run, or a `-` and such
a run; that line's spaces and tabs are the indentation, which every content
line begins with and which is not content (a line of nothing but spaces and
tabs being an empty line); each content line stands for its text and a
newline, however its line break is written; and a `-` before the closing
run takes the last line's newline off. A line which begins with a shorter
run of backticks is content, and one which begins with a longer run is a
syntax error. Unlike a multi-line string's, a template's line has no
escape: a `\` at the end of a line is content.

```
$ fvi --no-read --write-format=compact 'const n = 5; `n is ${n}, raw is \n and "this"`'
"n is 5, raw is \\n and \"this\""
```

````
const greeting = ```
  Hello, ${name}!
    This line begins with two spaces.
  -```
````

* **Holes.** A hole is `$`, then `{`, an expression, and `}`:
  `${a.b + 1}`. Its value is rendered: a `string` as its content, and any
  other value as the [`debug` format](../formats/debug.md) writes it,
  compact. A hole's expression may span lines, a line break there being
  whitespace, as inside parentheses; and its line, in a multi-line
  template, counts for indentation as if the hole's contents were not
  there, so its continuation lines need no indentation. The text after a
  hole continues its line. A hole may hold a template, so templates nest.
* **Keywords.** After its expression, a hole may take keyword arguments, in
  every form a call's take (see [keyword arguments](#keyword-arguments)):
  `k: v`, `:name`, `k: ?v`, and `...: record`. Every hole takes `minWidth`
  and `maxWidth`, each a non-negative `int`, which count display columns
  (a wide character is two, a combining mark none) and apply after the
  value is rendered: `maxWidth` cuts the text to that width at a boundary
  of its grapheme clusters, leaving out a wide character which would go
  past it, and then `minWidth` pads it with spaces on the right. A
  `maxWidth` less than the `minWidth` is an error, and so is a keyword the
  hole does not take.
* **Directives.** A hole may be named, `$<name>{...}`, the name an
  identifier directly after the `$`, for how its value is rendered:

  * `quote` renders a `string` as an FVAL1 string literal, quotes and
    escapes included; a value of another type is an error.
  * `fval1`, `fvj1`, `json`, `jsonc`, and `debug`, the names of the
    [data formats](../runtime/data-formats.md), render the value as that
    format's `write` writes it, compact unless the hole gives a `layout`,
    or an `indent`, which asks for the indented layout. Such a hole takes
    that `write`'s keyword arguments, `layout`, `indent`, `prefixed`,
    `palette`, and `width` (but `incrementalWrites`, which means nothing for
    text made whole), with the same meanings and errors:
    `$fval1{x, layout: @indented}`, or `$fval1{x, indent: 4}`. A value the
    format cannot write is that format's error.

  A hole without a name renders a `string` as its content, where
  `$debug{...}` renders it quoted. Any other name is an error, and names
  are case-sensitive. The widths apply after the directive renders.
* **`void`.** A hole whose expression produces `void` is the usual error for
  an expression which produces `void` as a method argument, unless the hole
  asks for it, with `?` before its value, as an
  [optional argument](#expressions) does: `${?x}` renders as nothing
  where `x` produces `void`, before its widths apply. As for an optional
  argument, the `?` takes one `operand`.
* **Escaping.** A `$` begins a hole only directly before a `{`, or before
  an identifier and then a `{` (a directive's hole). `$$` is a literal `$`,
  and any other `$` is literal too: `` `$5` `` is `"$5"`, and `` `$${x}` ``
  is `"${x}"`.
* **Declared hole marker.** For text with many `$` in it, a multi-line
  template may declare its own hole marker: a run of two or more `$`
  directly after the opening backticks, on the opener line, ` ```$$ `.
  With a marker of N `$`, the last N `$` of a run of them, directly before
  a `{` (or before an identifier and then a `{`), begin a hole, and any
  before them are literal; every other `$` is literal, and `$$` is not
  special. So in a template opened with ` ```$$ `, `$${x}` is a hole,
  `$$${x}` is a `$` and then a hole, and `${x}`, `$5`, and `$$` are
  literal. A marker of one `$` is a syntax error (it is the default
  already). A template in a hole has its own marker, or the default.
  A single-line template has no opener line, and so no declared marker.
* **Where.** A template is an `operand`, like a literal, and is taken
  wherever an expression is; it is not a string literal, and so is not a
  record key, a symbol's string, a quoted name after a `.`, or the name in
  `#ident(...)`. A part takes one as it takes any expression:
  ``{ (`k${n}`): 1 }``.

A template is a call of the [intrinsics object](../runtime/intrinsics.md)'s
method `interpolate` (see
[core syntax and transformations](#core-syntax-and-transformations)): its
first argument is an array of the template's literal pieces, one `string`
before each hole and one after the last, and the rest are its holes, each
a record of the hole's `value`, its directive's `name` (a symbol), if it has
one, and its `keywords` (a record), if it has any. The record is what a
record literal would build, so a `${?x}` hole's record has no `value` where
`x` produces `void`. The template's text is the pieces, with each hole's
rendering between the pieces on either side of it; an error about a hole
is located at it.

```
$ fvi --no-read --write-format=compact '`[${"ab", minWidth: 4}] [${"abcdef", maxWidth: 3}] [${[1, 2]}] [${?{}[@k]}]`'
"[ab  ] [abc] [[1,2]] []"

$ fvi --no-read --write-format=compact '`$$${1} $5 $${x}`'
"$1 $5 ${x}"

$ fvi --no-read '`a ${void} b`'
program:1:6-9: Cannot use an expression which produces `void` as a method argument.

$ fvi --no-read '`a ${1, minWidth: 5, maxWidth: 2} b`'
program:1:4-33: Keyword argument `maxWidth` must not be less than `minWidth` (`5`); got `2`.

$ fvi --no-read --write-format=compact '`$quote{"a\"b"} $fval1{[1, "x"]} $json{{ a: [1.5] }} $debug{"s"} ${"s"}`'
"\"a\\\"b\" [1,\"x\"] {\"a\":[1.5]} \"s\" s"

$ fvi --no-read --write-format=compact '`$fval1{{ a: [1] }, layout: @indented}`'
"{\n  a: [\n    1\n  ]\n}"

$ fvi --no-read '`$quote{5}`'
program:1:2-10: Template directive `quote` needs a `string`; got a value of type `int`.

$ fvi --no-read '`$nope{5}`'
program:1:2-9: Unknown template directive: `nope`.
```

````
const price = ```$$
  ${name} costs $5; the total is $$${total}.
  -```
````

### Operator clusters

The binary operators come in **clusters**: `??` (the
[`void` wrangler](#the-void-wrangler)); the
[comparison](#comparison-operators) and [boolean](#boolean-operators)
operators; the [arithmetic](#arithmetic-operators) operators; and the
[bitwise](#bitwise-operators) operators; and the
[coercion operator](#the-coercion-operator-as) `as`. Outside
parentheses, the binary operators of an expression are of one cluster; an
expression with operators of two is a syntax error, which parentheses
resolve. The one combination allowed is a comparison as an operand of `&&`
or `||`, as the comparison and boolean operators are one cluster. The
[conditional operator](#the-conditional-operator) is in no cluster: it binds
loosest of all, so that each of its three parts may be an expression of any
cluster's operators, and it is an operand of an operator only in
parentheses. Within a cluster, from the tightest-binding:

| Cluster | Operators, tightest first | Joining |
|:--------|:--------------------------|:--------|
| arithmetic | `**`; then `*`, `/`, `%`; then `+`, `-` | `**` from the right; the others from the left |
| bitwise | `<<`, `>>`; then `&`; then `^`; then `|` | from the left |
| coercion | `as` | from the left |
| comparison and boolean | the comparison operators, `instanceof` among them; then `&&`; then `||` | comparisons do not chain; `&&` and `||` from the left |
| `void` wrangler | `??` | a chain of any length |

A prefix operator (`!`, `~`, `+`, `-`), or a presence test (`a?`), is in no
cluster: it binds tighter than every binary operator, and stands beside any
of them but `??` (see [prefix operators](#prefix-operators) and
[the `?` operator](#the--operator)).

### Examples

From `fvi`, which binds the variable `it` to each value read:

```
$ fvi 'it[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'it[@x]' <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'it[1][@x][2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'it.payload[@filled]' <<<'#Donut@2 { filled: false, coated: true }'
false

$ fvi 'it.type; it.length' <<<'["a", "b"]'
@array
2
```

A key or a method's argument is an expression, evaluated in the same
environment:

```
$ fvi 'it[@items][it[@n]]
it[it[@k]].length
it[@data].hash(it[@algorithm]).tag
it[@data].hash(...[it[@algorithm]]).tag' <<<'{ algorithm: @fid1, data: [1], items: [7, 8, 9], k: "items", n: 1 }'
8
3
@fid1
@fid1
```

A getter call, a bracket form, and a call are each the method call they stand
for:

```
$ fvi --write-format=compact 'it.length
it."get length"()
it[1]
it."op []"(1)
iota().sequence
iota."op ()"().sequence' <<<'["a", "b"]'
2
2
"b"
"b"
0
1
```

A getter call or a bracket form applies to a literal as to any expression, and
the variable `it` need not appear at all:

```
$ fvi '[1, 2, 3].length' <<<'null'
3

$ fvi '{ a: 1 }[@a]
"漢字".displayWidth
it' <<<'"x"'
1
4
"x"

$ fvi '#0x[0102].hash(@fid1)' <<<'null'
#base64[fid1: KdJr7hLONnD0-f-2ePfvTurFHof7Lrmo6rFbiXoDqig]
```

A getter call applies to a parenthesized expression:

```
$ fvi '(1).type; (-42).type' <<<'null'
@int
@int

$ fvi '(it[@a]).length
((it)[@a])[1]' <<<'{ a: [1, 2] }'
2
2

$ fvi --no-read '(@sym).string; @sym.string'
"sym"
@sym.string
```

Expressions in a literal make it a construction, built from each value read:

```
$ fvi '{ first: it[0], n: it.length }' <<<'[10, 20]'
{
  first: 10,
  n: 2
}

$ fvi --no-read '[void * 2, [1, 2].length]'
[
  void * 2,
  2
]
```

Spread entries place an array's elements, or a record's properties, among the
literal's own:

```
$ fvi --write-format=compact '[...it[@a], 3, ...it[@a]]' <<<'{ a: [1, void] }'
[1,void,3,1,void]

$ fvi --write-format=compact '{ ...it, b: 3, c: void }' <<<'{ a: 1, b: 2, c: 3 }'
{a:1,b:3}

$ fvi --write-format=compact '#Pair@1 [...it, ...args]' <<<'[1, 2]'
#Pair@1[1,2]
```

## How Flan extends FVAL1

Flan starts from FVAL1 and adds to it. Everything it does not add is
FVAL1's: the text encoding, the tokens, whitespace, and comments, and the
syntax of every literal value, as the [FVAL1](../formats/fval1/README.md)
chapter specifies them. The additions:

* **Method calls.** A value may be followed by a method call
  (`.name(arguments)`), or by one of the forms that stand for one, a
  getter call (`.name`), a bracket form (`[key]`), or a call (`(arguments)`),
  each of which picks out something about the value before it, and may
  itself be followed by another: `[1, 2, 3].length`, `it[@x][2]`. A
  method call's or a call's arguments and a bracket form's key are
  expressions: `it[@items][it[@n]]`. FVAL1 has none of these; the
  methods are Flan's, and each type's page lists the ones its type has.
* **Variables.** An identifier where a value could begin, other than a word
  the value syntax reserves or one of Flan's own reserved words (`const`,
  `let`, `if`, `fn`, and the rest), is a variable: a reference to a binding, such
  as `it` or `stdout`. In FVAL1, such a word is a syntax error. A variable
  of any name, an identifier or not, is also written `#ident("<name>")`.
* **Environments.** An expression is evaluated in an environment, which binds
  names to values. The [global
  environment](../runtime/README.md#the-global-environment) binds none: a
  program [imports](#imports) what it uses, and the context running the
  evaluation binds its own names beside the imports, as `fvi` binds `it` to
  the value read.
* **Parentheses.** `(` expression `)` is an expression, which a getter call
  or any of the other forms may follow: `(1).type`, `(it[@a]).length`.
* **Quoted member names.** The name after a `.` may be a quoted string, as a
  record key may: `it."length"` is `it.length`, and a name which is not an
  identifier is written this way.
* **Everything applied to a value is a method call.** A getter call, a bracket
  form, and a call are not operations of their own: `a.name` is another way
  to write `a."get name"()`, `a[k]` is another way to write `a."op []"(k)`,
  and `f(x, y)` is another way to write `f."op ()"(x, y)`, each a call of
  the method so named (see
  [core syntax and transformations](#core-syntax-and-transformations)). A
  [function](../runtime/function.md) is an object which has the method
  `op ()`.
* **Tags beyond the tag rule.** A pickle or hash tag, or a `quant` unit,
  in a literal may be outside its FVAL1
  [tag syntax](../data-model/README.md#tags), unquoted or quoted
  (`#core.DataFormat {}`, `#"widget"(1)`, `#"Odd Tag"(1)`, `#quant["a b": 1]`),
  as the [`pickle`](../data-model/pickle.md#flan-syntax),
  [`hash`](../data-model/hash.md#flan-syntax), and
  [`quant`](../data-model/quant.md#flan-syntax) pages describe. Such a value is
  a value like any other, but FVAL1 cannot write it; the
  [`debug` form](../formats/debug.md) can.
* **Constructions.** Inside a compound literal, an array element, a record
  value, and the count of a hole run each hold an expression, written as it
  stands: `[it, 1]`, `{ n: it.length }`, `[void * n]`. A record key and
  a pickle's tag hold an expression only in parentheses, `{ (k): 1 }`,
  `#(t)(1)`, since a word there is the key or the tag itself; and the
  parentheses of the payload of a pickle hold an expression
  (`#Tag@1(it.length)`, `#EpochDay@1(it[@day])`). A literal with any
  expression in it other than a literal value is a **construction**, which
  builds its value each time it is evaluated. In FVAL1, a word other than the
  reserved ones is a syntax error inside a literal, nothing follows a value
  there but a `,` or the closing bracket, a `(` in any of these places is a
  syntax error, and a
  payload's parentheses hold only a value. Each type's page states what each
  of its positions takes.
* **`void` entries.** In a record literal, `void` may stand in place of a
  property's value, `{ a: 1, a: void }`, meaning that the record has no
  property with that key, as the
  [`record`](../data-model/record.md#flan-syntax) page describes. A record
  literal with one is a construction too. In FVAL1, `void` there is a syntax
  error.
* **Spread entries.** In an array or record literal, `...` and an expression
  may stand among the elements or the entries: `[...it, 1]`,
  `{ ...it, a: 1 }`. A spread entry places the elements of an array, or
  the properties of a record, where it stands, as the
  [`array`](../data-model/array.md#flan-syntax) and
  [`record`](../data-model/record.md#flan-syntax) pages describe, and a
  literal with one is a construction too. Among a method call's or a call's
  arguments, the elements of an array may be spread the same way:
  `it.f(...args)`. A spread of a value of another type converts it first,
  by [`as`](#spreads-and-as). In FVAL1, `...` is a syntax error.
* **The `void` wrangler.** `a ?? b` is what `a` produces, or what `b`
  produces if `a` [produces `void`](#producing-void): `iota().name ??
  "(unnamed)"`. In FVAL1, a `?` is a syntax error.
* **Comparison operators.** `a :==: b`, `a :<: b`, `a == b`, `a < b`, and
  ten more say whether two values are equal and how they are ordered, as the
  [comparison operators](#comparison-operators) section describes:
  `it.length :>: 3`. In FVAL1, none is a token.
* **Boolean operators.** `a && b` and `a || b` are the "and" and "or" of two
  `boolean`s, evaluating `b` only if it decides the result, as the
  [boolean operators](#boolean-operators) section describes:
  `it.length > 0 && it[0] == 1`. In FVAL1, neither is a token.
* **The conditional operator.** `c ? a : b` is `a` if `c` is `true` and `b`
  if it is `false`, evaluating only the one chosen, as the
  [conditional operator](#the-conditional-operator) section describes:
  `it.length > 0 ? it[0] : @none`. In FVAL1, `?` is not a token.
* **Arithmetic operators.** `a + b`, `a - b`, `a * b`, `a / b`, `a % b`,
  and `a ** b` are the sum, difference, product, quotient, remainder, and
  power of two `int`s, as the [arithmetic operators](#arithmetic-operators)
  section describes: `it.length - 1`. In FVAL1, `+` and `-` are only a
  number's sign, `/`, `%`, and `**` are no tokens, and `*` is only part of a
  run of holes.
* **Bitwise operators.** `a << b`, `a >> b`, `a & b`, `a ^ b`, and `a | b`
  are the shifts and the bitwise "and", "exclusive or", and "or" of two
  `int`s, as the [bitwise operators](#bitwise-operators) section describes:
  `it & 0xff`. In FVAL1, none is a token.
* **The coercion operator.** `x as C` converts a value to a class, as the
  [coercion operator](#the-coercion-operator-as) section describes:
  `it.length as Float`. The word `as` is reserved. In FVAL1, `as` is a
  word like any other, and so a syntax error.
* **Prefix operators.** `!a` is the logical "not" of a `boolean`, `~a` the
  bitwise "not" of an `int`, and `-a` and `+a` the negation and the value
  itself of an `int` or a `float`, each a method call on the expression
  after it, as the [prefix operators](#prefix-operators) section describes:
  `!(it.length :>: 3)`, `-it[0]`. A sign directly before a number is part
  of the number, as in FVAL1, unless it follows an operand, where it is the
  binary operator. In FVAL1, `!` and `~` are not tokens, and a sign which is
  not directly before a number is an invalid number.
* **Statements.** Several statements, one per line or separated by `;`,
  are evaluated in order: `it.type; it.length`. A statement is an
  expression, a declaration, or a function statement. In a top-level
  program and in a block, a line break outside every delimiter and comment
  ends a statement, as the [top-level programs](#top-level-programs)
  section describes; everywhere else, it is whitespace, as in FVAL1.
* **Doc comments.** A run of three or more `-`, ending its line, opens a
  doc comment, which documents the file, a file-level declaration, or a
  parameter, as the [doc comments](#doc-comments) section describes. In
  FVAL1, a `-` not before a number is an invalid number.
* **Declarations.** `const <name> = <expression>` is a statement which binds
  a name to a value for the statements after it, as the
  [`const` declarations](#const-declarations) section describes: `const n =
  it.length; [n, n]`. `let <name> = <expression>` declares a variable,
  which an assignment, `<name> = <expression>`, may change, as the
  [`let` declarations and assignments](#let-declarations-and-assignments)
  section describes. The words `const` and `let` are reserved.
* **Blocks.** `{ <statement>; ... }` is an expression made of statements, in
  a scope of its own, which produces the value of a final `=> <expression>`
  statement, or `void` without one, as the [blocks](#blocks) section
  describes: `{ const n = it.length; => [n, n] }`. A `{` begins a block
  unless what follows it makes a record. In FVAL1, `{` always begins a
  record, and `=>` is not a token.
* **`if`.** `if (<test>) <block> else <block>` is an expression which
  evaluates the test, a `boolean`, and then one of the blocks, producing what
  it produces, as the [`if`](#if) section describes:
  `if (it.length > 2) { => @long } else { => @short }`. The words `if` and
  `else` are reserved.
* **`block` and named `break`.** `block <name> { ... }` is an expression
  which evaluates its block, which `break <name> => <expr>` or
  `break <name> => void` inside it ends at once, as the
  [named blocks](#named-blocks-and-break) section describes. The words
  `block` and `breaker` are reserved.
* **`while`.** `while (<condition>) <block>` is an expression which
  evaluates its block again and again while its condition, a `boolean`, is
  `true`, which `break` and `continue` in it end early, as the
  [`while`](#while) section describes. The words `while`, `break`, and
  `continue` are reserved.
* **Functions.** `fn <name>(<params>) <block>`, or `=> <expression>` in
  place of the block, is an expression whose value is a new function, which
  a call evaluates the block or expression of with the parameters bound to
  the arguments, as the [functions](#functions) section describes:
  `(fn (x, y) => x + y)(1, 2)`. A statement which is a named `fn` and
  nothing else is a function statement, which binds the name, as a `const`
  does. The word `fn` is reserved.

A literal never carries the `fval1:` format prefix, which names a text of
FVAL1 rather than a part of a program.

## Evaluation

* An expression is evaluated in an environment. A variable evaluates to the
  value the environment binds to its name, and it is a runtime error if the
  environment binds no such name; a literal, to the literal itself (parsed
  once, when the expression is); a construction, to the value it builds
  (below); and a parenthesized expression, to that expression's result, in
  the same environment.
* A construction is built anew each time it is evaluated. Its expressions
  (at value positions, in parts, and in spread entries) are evaluated in the
  environment the construction is, left to right as written, each once, and
  the value is the literal's with each expression's result in its place, and
  the elements or properties of each spread entry's result in that entry's
  place. Each position takes values of
  its own kind, which the page of the type it belongs to gives under "Flan
  syntax": an [array](../data-model/array.md#flan-syntax)'s elements, hole
  counts, and spread entries, a
  [record](../data-model/record.md#flan-syntax)'s keys and values (including
  what a repeated key, a `void` entry, and a spread entry mean), a
  [pickle](../data-model/pickle.md#flan-syntax)'s tag and payload, and a
  [hash](../data-model/hash.md#flan-syntax)'s tag.
* An expression followed by a getter call, a method call, a bracket form, or a
  call evaluates the expression first, and the form applies to its result,
  the receiver. So a chain is applied left to right: `it[1][@x][2]` gets
  element 1 of `it`, then property `"x"` of that, then element 2 of that.
* A [`void` wrangler](#the-void-wrangler) evaluates its operands left to
  right, in the environment it is evaluated in, up to the first which
  produces a value, which is its result; the operands after that one are not
  evaluated. If none produces a value, it produces none.
* The result of each of the four forms is itself an ordinary value: `.length`
  yields an `int`, `.type` yields a symbol, `[index]` on a `blob` yields an
  `int`, and so on. So any result can be the receiver of another:
  `it.tag.type` on a pickle yields `@symbol`, and `it.blob.length`
  on a hash yields the payload length in bytes. (A method may instead produce
  [`void`](#producing-void).)
* Which methods a value has depends only on its type, except for a value of
  type [`object`](../runtime/object.md), where it depends on the object. For
  example, `.length` applies to every array, string, and `blob`, and to
  nothing else, and `.displayWidth` applies only to strings; `()` applies to
  the objects which are functions.
* A method call's or a call's arguments (each argument spread's expression,
  and each optional argument's operand, among them) and a bracket form's key
  are evaluated after the receiver,
  left to right as written, each once, in the environment the whole
  expression is evaluated in. Nothing binds the receiver for the arguments:
  `it[@items][it[@n]]` takes `n` from `it`, not from
  `it[@items]`. Then the method is applied to the receiver with the
  arguments' results, each argument spread's elements in its place and each
  optional argument's value, if it has one, in its place, and the number of
  those is the argument count the method checks. So an error in an
  argument is reported before what is wrong with the method call itself,
  such as a method the receiver's type does not have, a receiver which takes
  no bracket form or cannot be called, or the wrong number of arguments.
  With an argument spread or an optional argument among them, the arguments
  together are one array, made as the
  [array literal](../data-model/array.md#flan-syntax) of the same items would
  be (an optional argument being the spread of an array of its value, or of
  none), which is checked to be an array with no holes once all of
  it is evaluated (see [Flan AST types](./ast.md#apply)). Keyword
  arguments are evaluated after all the positional ones, left to right as
  written, and together make a record, as the record literal of the same
  entries would (an optional keyword argument being an optional entry, and
  a keyword spread a spread), whose entries are the keyword arguments the
  method gets.
* A method call applies the method to the receiver with its arguments and
  yields a value, and so does each of the other forms, being a method call.
  The methods Flan defines, and what each accepts, are listed on the type
  pages, and the ones every type has, `.type` and `.hash()`, among the
  [universal methods](../data-model/README.md#universal-methods). A method
  may take optional arguments after its required ones, as a stream's
  `printStr` does, and keyword arguments, as a data format's `write` does;
  its page says so.
* In a top-level program, the statements are evaluated in order, each once,
  as in a block. An expression is evaluated in the program's environment as
  it then stands, and emits its own result, or nothing if it produces
  `void`. A [`const` declaration](#const-declarations) evaluates its
  expression in that environment, and the statements after it are evaluated
  in an environment which is that one with the declaration's name bound to
  the value, in place of any binding the name had. A declaration emits
  nothing.

### Producing `void`

A method, and so a call of a function, may **produce `void`**, that is, no value
at all: it is applied for what it does, as a [stream](../runtime/streams.md)'s
`printStr` is applied for what it prints. An expression whose last getter call,
method call, bracket form, or call produces `void` produces `void` itself, and
so does that expression in parentheses. A getter may produce `void` too, where
what it gets is not there, as the `.name` of an [`iota`](../runtime/iota.md)
which has no name does, and so may a method which looks something up, where
what it looks for is not there: a bracket form in a position which accepts
`void` (see below) for a key or index that does not exist, and a
`.locate()` (or one of its kin) for an element it does not find. The
expression `void` produces `void` and does nothing else, as does a [block](#blocks) without a result. A reference to a
[function](#functions)'s optional parameter which the call did not give produces
`void` too.

* At the top level, an expression which produces `void` yields no result:
  a context which writes each result, as `fvi` does, writes nothing for it.
* Anywhere a value is required, an expression which produces `void` is a
  runtime error: as the receiver of a getter call, a method call, a bracket
  form, or a call; as an argument or a bracket key; as an array element, a
  hole count, a record key or value, or a pickle's tag or payload; and as
  the operand of a spread entry, and the arguments of a call with an
  argument spread. It does not make a
  hole or an absent entry: those are what `void` written as an array
  element or a record entry's value means, where the literal's syntax reads
  it before any expression (so `[void]` has a hole, and `[(void)]` is the
  error).
* A [`void` wrangler](#the-void-wrangler) gives an expression which may
  produce `void` an alternative: `a ?? b` is what `a` produces, or else
  what `b` does. It is how a program has a value either way.
* The [`?` operator](#the--operator) tells whether an expression produces a
  value: `a?` is `true` or `false`.
* Since `void` is not a value, a lookup that produces it can be lenient
  without the absence going anywhere unnoticed: unlike JavaScript's
  `undefined`, `void` cannot be kept in a variable or an array element to
  surface somewhere else later. Choosing to accept a possible `void` is
  always an explicit act, made where it is produced: a `?` before what may
  be `void` marks each place that takes one, an
  [optional parameter](#functions) (`fn (?x)`, `fn (k: ?x)`), an
  [optional argument](#expressions) (`f(?x)`, `f(k: ?x)`), an
  [optional declaration](#const-declarations) (`const ?x = ...`,
  `let ?x = ...`, and `let ?x` alone), an
  [optional assignment](#let-declarations-and-assignments) (`x = ?y`), an
  [optional element, entry, or indexed value](#expressions) (`[?x]`,
  `{ k: ?x }`, `[(i): ?x]`), a marked
  result (`=> ?x`, a function's `=> ?x`, `return ?x`, `break ?x`,
  `break k => ?x`), and a marked expression statement (`?x`); and `??` and
  the `?` operator take one by what they are.

**Positions which accept `void`.** Where an expression stands decides, by
the syntax alone, whether it is in a position which accepts `void`, and so
which method a bracket form there calls: `op ?[]`, which produces `void`
for a key or index that does not exist, or `op []`, which fails for it with
its own error (``No such key: `b`.``, ``Index 5 out of range (length
2).``). So `{ a: 1 }[@b] ?? 5` is `5`, with no companion form that is
lenient, while `{ a: 1 }[@b] + 1` fails at the bracket form, saying why.

| Position | Accepts `void`? |
|---|---|
| the operand of the `?` operator (`x[k]?`) | yes |
| each operand of `??` but the last (`x[k] ?? d`) | yes |
| an operand marked with `?`: an argument, a keyword argument, an array element, a record entry's value (`f(?x[k])`, `f(k: ?x[k])`, `[?x[k]]`, `{ a: ?x[k] }`) | yes |
| an optional declaration's expression (`const ?v = x[k]`, `let ?v = x[k]`) | yes |
| the operand of an optional assignment (`v = ?x[k]`) | yes |
| a marked result (`=> ?x[k]`, `fn () => ?x[k]`, `return ?x[k]`, `break ?x[k]`, `break b => ?x[k]`) | yes |
| a marked expression statement (`?x[k]`), at the top level too (`fvi '?it[@a]'`, `flan --eval '?x[k]'`) | yes |
| a block's result (`=> x[k]`), an `if`'s or a conditional's branches, the last operand of `??`, and parentheses | as the position of the form around it |
| anything else: the target of a call or a bracket form (`x[a][b] ?? d` fails for a missing `a`), an argument, element, or entry without `?`, an operand of any other operator, a test, a `const`'s or a `let`'s value, an assignment's value without `?`, a function's result without `?`, `return` or `break` without `?`, and a statement whose value is not used | no |

A function's result, a program's, and a top-level statement's are told only
by their own `?`: whether `void` is accepted where the function is called,
or by the context which runs the program, cannot be known from the text.

```
$ fvi --no-read --write-format=compact 'stdout.printStr("a\n"); 1; stdout.printStr("b\n")'
a
1
b

$ fvi --no-read '[1, stdout.printStr("")]'
program:1:5-23: Cannot use an expression which produces `void` as a method argument.

$ fvi --no-read --write-format=compact '[1, iota().name ?? "(unnamed)"]'
[1,"(unnamed)"]

$ fvi --no-read --write-format=compact '[{ a: 1 }[@b] ?? 5, [1, void, 3][1] ?? @hole]'
[5,@hole]

$ fvi --no-read '{ a: 1 }[@b] + 1'
program:1:1-12: No such key: `b`.

$ fvi --write-format=compact '?it[@name]' <<<'{ name: "x" } { id: 1 } { name: "z" }'
"x"
"z"
```

## Errors

Evaluation is strict: where a value is required and there is none, there is
no silent fallback to `undefined` or `null`, and a program that may meet an
absence tests for it (with `??` or `?`, where what it calls
[produces `void`](#producing-void)). The system reports a runtime error due
to:

* A variable which the environment does not bind. (A context may well check
  for this before evaluating anything, as `fvi` does, reporting it as its own
  kind of error; the runtime error is what the library itself reports.)
* An attempt to access a key or index that doesn't exist on a value
  (including if the value has no keys or indices), with the bracket form
  `[key]`, except in a position which [accepts `void`](#producing-void),
  where it produces `void` instead. Negative indices and array holes
  count as nonexistent. A key of the wrong type is an error too:
  a record's key is a `symbol`, or a `string` naming one, so `it[1]` on a
  record is an error, and an index is an `int`, so `it["1"]` on an array is
  an error.
* A method call whose method the value's type does not have, whose argument
  count is wrong, or whose arguments are not what the method accepts.
* A getter call whose getter the value's type does not have.
* A call of a value which is not a function, or of a function with the wrong
  number of arguments, or with arguments which are not what it accepts.
* An expression which [produces `void`](#producing-void), where a value is
  required.
* An alternative of a [`void` wrangler](#the-void-wrangler) whose own
  evaluation fails, when it is evaluated. The error names the alternative.
* A method call's or a call's argument, or a bracket form's key, whose own
  evaluation fails; and the arguments of a call with an argument spread,
  when they are not an `array` with no holes.
* An expression in an array or record literal whose result is not what its
  place takes, or whose own evaluation fails. Such a literal is calls of the
  intrinsics object's methods `array`, `emptyArray`, and `record`, and of
  arrays' `append` and `concat` and records' `with`, `without`, and
  `overlay` (see [arrays](./ast.md#arrays) and [records](./ast.md#records)),
  whose errors are those methods': an element, a spread's operand, a hole
  count, or a computed record key is one of their arguments, and an error
  about it is located at it. A hole count may be `0`, a run of no holes.

An error anywhere in an expression (in a variable, in any expression or
spread entry of a construction, in any getter call, method call, bracket
form, or call, or in an operand of a `void` wrangler which is evaluated) is
an error for the whole expression; nothing after it is evaluated.
In a top-level program, evaluation stops at the failing statement: the
results emitted before it stand, and no statement after it is evaluated.
An error in a declaration's expression names the declaration's value, as
``In `const` value `<text>`: ...``.
The exact text of every runtime error is specified in the
[errors](./errors.md#runtime-errors) page. A program can catch some of
them, and raise its own, with [`try` and `throw`](#errors-as-values-try-and-throw).

## Grammar

The syntax, in the [notation](../formats/fval1/README.md#notation) of the
FVAL1 chapter. The AST that each form parses to is given on the
[Flan AST types](./ast.md#from-text-to-nodes) page. `identifier`, `string`, `int`, and `value` are those of
FVAL1's [grammar](../formats/fval1/README.md#grammar), and `literal` is any
`value`, except that within it the productions below from `array` on are
Flan's own, in place of FVAL1's: `array`, an array's `element`, `hole`, and
`indexed` entry, a record's
`property`, `pickle`, `formPayload`, `hash`, and `quant`, and `tag`, which in
Flan is the tag of a pickle and of a hash and a `quant`'s unit, in place of
FVAL1's `typeTag` and `tag`. An `element`, a `hole`'s count, and a
`property`'s value take an `expression`, which the `,` or the closing bracket
after it ends; a `property`'s key and a `pickle`'s tag take a `part`, a
parenthesized expression; `property` also takes `"void"` as its value, a
`void` entry; `element` and `property` each also take a `spread`; and
`formPayload`, a pickle's payload, takes an `expression` between its
parentheses.

```
topLevelProgram ::= (import ";")* statement (";" statement)* ";"?
import         ::= "import" "{" binding ("," binding)* ","? "}" "from" source
                 | "import" identifier "from" source
binding        ::= identifier (":" identifier)?
source         ::= identifier ":" identifier?
statement      ::= declaration | assignment | functionStmt | expression
                 | "?" operand
declaration    ::= ("const" | "let") "?"? variable "=" expression
                 | "let" "?" variable
assignment     ::= variable "=" (expression | "?" operand)
                 | variable compoundOp expression
compoundOp     ::= "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>="
                 | "&=" | "^=" | "|="
functionStmt   ::= "fn" identifier "(" params? ")" (block | "=>" result)
result         ::= expression | "?" operand
expression     ::= operatorExpr | operatorExpr "?" expression ":" expression
                 | ifExpr | namedBlock | namedBreak | whileExpr | loopCall
                 | functionExpr | tryExpr | throwExpr
operatorExpr   ::= operand | operand "??" operatorExpr | comparison | logical
                 | sum | bitwise | coercion
ifExpr         ::= "if" "(" expression ")" block ("else" (block | ifExpr))?
namedBlock     ::= "block" identifier block
namedBreak     ::= "break" identifier "=>" (result | "void")
whileExpr      ::= "while" "(" expression ")" block
loopCall       ::= "break" (result | "void")? | "continue"
                 | "return" (result | "void")?
functionExpr   ::= "fn" identifier? "(" params? ")" (block | "=>" result)
tryExpr        ::= "try" block ("catch" ("(" identifier ")")? block)?
                   ("finally" block)?
throwExpr      ::= "throw" (expression | "{" expression ("," keywordArg)* "}")
params         ::= positionals ("," keywordParam)* ("," keywordRest)?
                 | keywordParam ("," keywordParam)* ("," keywordRest)?
                 | keywordRest
keywordRest    ::= "..." ":" identifier
positionals    ::= param ("," param)* ("," "..." identifier)?
                 | "..." identifier
param          ::= "?"? identifier
keywordParam   ::= identifier ":" "?"? identifier
                 | ":" "?"? identifier
comparison     ::= operand comparisonOp operand
logical        ::= conjunct (("&&" | "||") conjunct)+
conjunct       ::= comparison | operand
comparisonOp   ::= ":==:" | ":!=:" | ":<:" | ":<=:" | ":>:" | ":>=:" | ":<=>:"
                 | "==" | "!=" | "<" | "<=" | ">" | ">=" | "<=>" | "instanceof"
sum            ::= product (("+" | "-") product)+ | product ("*" | "/" | "%") power
                 | postfixed "**" power
product        ::= power | product ("*" | "/" | "%") power
power          ::= operand | postfixed "**" power
bitwise        ::= bitOr
bitOr          ::= bitXor ("|" bitXor)*
bitXor         ::= bitAnd ("^" bitAnd)*
bitAnd         ::= shift ("&" shift)*
shift          ::= operand (("<<" | ">>") operand)*
coercion       ::= operand ("as" operand)+
operand        ::= prefixOp operand | postfixed | postfixed "?"
prefixOp       ::= "!" | "~" | "+" | "-"
postfixed      ::= primary
                 | newExpr
                 | postfixed "." name
                 | postfixed "." name "(" arguments? ")"
                 | postfixed "[" key "]"
                 | postfixed "[" key? (".." | "..!") key "]"
                 | postfixed "[" key (".." | "..!") "]"
                 | postfixed "(" arguments? ")"
newExpr        ::= "new" (variable | namespaceRef | "(" expression ")")
                   "(" arguments? ")"
primary        ::= variable | namespaceRef | literal | template
                 | "(" expression ")" | block
                 | "breaker" identifier
template       ::= "`" (templateText | templateHole)* "`"
                 | ticks ("$" "$"+)? lineBreak templateLine* indentation "-"? ticks
templateHole   ::= marker identifier? "{" (expression | "?" operand)
                   ("," keywordArg)* "}"
docComment     ::= dashes lineBreak docLine* indentation dashes
block          ::= "{" (statement ";")* ("=>" result ";"?)? "}"
variable       ::= identifier | "#" "ident" "(" string ")"
namespaceRef   ::= variable "." name
key            ::= expression
name           ::= identifier | string
arguments      ::= argument ("," argument)* ("," keywordArg)*
                 | keywordArg ("," keywordArg)*
argument       ::= expression | spread | "?" operand
keywordArg     ::= identifier ":" (expression | "?" operand)
                 | ":" "?"? identifier
                 | "..." ":" expression

part           ::= "(" expression ")"
spread         ::= "..." expression
array          ::= "[" "]" | "[" element ("," element)* ("," indexed)* "]"
                 | "[" indexed ("," indexed)* "]"
element        ::= expression | hole | spread | "?" operand
hole           ::= "void" | "void" "*" expression
indexed        ::= (int | part) ":" (expression | "void" | "?" operand)
property       ::= (recordKey | part) ":" (expression | "void" | "?" operand)
                 | spread
pickle       ::= "#" (tag   | part) formPayload
formPayload    ::= "(" expression ")" | array | record
hash           ::= "#" base "[" tag ":" byteDigits "]"
quant          ::= "#" "quant" "[" tag ":" number "]"
tag            ::= (component ".")* component ("@" version)? | string

a.name   is defined as  a."get name"()
`a${x}b` is defined as  intrinsics.interpolate(["a", "b"], { value: x })
a[k]     is defined as  a."op []"(k), or as a."op ?[]"(k) where void is accepted
f(x, y)  is defined as  f."op ()"(x, y)
a :==: b is defined as  intrinsics."infix :==:"(a, b)
a :!=: b is defined as  intrinsics."infix :!=:"(a, b)
a :<: b  is defined as  intrinsics."infix :<:"(a, b)
a :<=: b is defined as  intrinsics."infix :<=:"(a, b)
a :>: b  is defined as  intrinsics."infix :>:"(a, b)
a :>=: b is defined as  intrinsics."infix :>=:"(a, b)
a :<=>: b is defined as  intrinsics."infix :<=>:"(a, b)
a == b   is defined as  intrinsics."infix =="(a, b)
a != b   is defined as  intrinsics."infix !="(a, b)
a < b    is defined as  intrinsics."infix <"(a, b)
a <= b   is defined as  intrinsics."infix <="(a, b)
a > b    is defined as  intrinsics."infix >"(a, b)
a >= b   is defined as  intrinsics."infix >="(a, b)
a <=> b  is defined as  intrinsics."infix <=>"(a, b)
a + b    is defined as  intrinsics."infix +"(a, b)
a - b    is defined as  intrinsics."infix -"(a, b)
a * b    is defined as  intrinsics."infix *"(a, b)
a / b    is defined as  intrinsics."infix /"(a, b)
a % b    is defined as  intrinsics."infix %"(a, b)
a ** b   is defined as  intrinsics."infix **"(a, b)
a?       is defined as  IsVoid(a)."op !"()
!a       is defined as  (a)."op !"()
~a       is defined as  (a)."op ~"()
+a       is defined as  (a)."op +"()
-a       is defined as  (a)."op -"()
```

An `expression` with a `?` is a
[conditional](#the-conditional-operator), defined as an `if`, whose test is
an `operatorExpr` and whose other two parts are `expression`s, which makes
it bind loosest and join from the right. An `operatorExpr` with a `??` is a
[`void` wrangler](#the-void-wrangler), which is core syntax and has no other
form. A `?` after a `postfixed` is the conditional's when the token after
it can begin an `operand`, and otherwise the presence test of
`postfixed "?"`; `??` is one token, so a test of a test is written with a
space or parentheses (`a? ?`, `(a?)?`). In each `"?" operand` (a
`statement`, a `result`, an `argument`, an `element`, or a `property`'s
value), the `operand` stands alone, so that a binary operator or a
conditional there needs parentheses; it is in a position which
[accepts `void`](#producing-void), and which of `op []` and `op ?[]` a
`postfixed "[" key "]"` calls is as that section states. In a slice form,
each `key` ends at the `..`, `..!`, or `]` after it; `..` and `..!` are
each one token, and a number does not take a `.` which another `.`
directly follows (see [the slice forms](#getter-calls-method-calls-bracket-forms-and-calls)).
A `comparison` has one
[comparison operator](#comparison-operators), and none follows its second
`operand` (but a [boolean operator](#boolean-operators) may, making the
comparison a `conjunct`). A `logical` has at least one `&&` or `||`, `&&`
binding tighter, each joining from the left; `&&` and `||` are each one
token. Each `comparisonOp` and `prefixOp` is one token, and a `!`
directly followed by `=` is the `comparisonOp` `!=`. A `sum` has at least
one [arithmetic operator](#arithmetic-operators), whose operators of one
level join from the left, but for `**`, which joins from the right; the
`postfixed` before a `**` is not a number written with a sign, and `**` is
one token. A `bitwise` has at least one
[bitwise operator](#bitwise-operators) (so it is not a lone `operand`),
each level joining from the left; `<<`, `>>`, `&`, `^`, and `|` are each
one token, the longest that matches (`&&` and `||` before `&` and `|`,
`<<` before `<=` and `<`, `>>` before `>=` and `>`, and a `compoundOp`
before the operator it begins with). A `coercion` has at
least one `as`, each joining from the left; `as` is a reserved word, and no
`operand`. A `+` or `-` directly
after the end of an `operand`
is the binary operator; otherwise, directly before a digit, a `.` and a
digit, or the word `infinity` or `nan`, it is the sign of a number, part of
its token, and not a `prefixOp`. A `key` ends at the `]`
after it, and each `argument` at the `,` or the `)` after it. Here `recordKey`, `component`, `version`, `base`,
`byteDigits`, and `number` are FVAL1's, and so is `record`, made of the
`property` above. An `indexed` entry's `int` is an `int` literal that is not
negative. As in FVAL1, a pickle's tag, a
`base`, and the word `quant` immediately follow the `#`. A hole's count which
is an `int` literal by itself is a literal count. Which `literal`s are values and which are
constructions is as the [expressions](#expressions) section states.

A `template` is one form, its text read character by character as
[templates](#templates) states, not as tokens: a `templateText` is a run of
characters other than a `$` which begins a `templateHole` (one before a
`{`, or before an `identifier` and a `{`), with `$$` standing for one `$` (but see `marker`),
and other than a backtick, a line break, and a control character other
than tab; a `marker` is `$`, or a multi-line template's declared hole
marker (its run of `$` after the opening `ticks`), with which `$$` stands
for itself and `$` before a `marker` is literal; `ticks` is a run of three
or more backticks, the opening and closing runs being of one length, the
opening run (and its marker) ending its line; a
`templateLine` is a content line, of `templateText` and `templateHole`s,
with its line break; and `indentation` is spaces and tabs. In a
`templateHole`, a line break is whitespace.

A `docComment` is one token, read character by character as
[doc comments](#doc-comments) states: `dashes` is a run of three or more
`-`, the opening and closing runs being of one length, the opening run
ending its line; and a `docLine` is a content line, of any characters but a
line break and a control character other than tab, with its line break. A
`---` is always a `docComment`'s opening, never `prefixOp`s or a sign. A
`docComment` may stand before a `param`, a `keywordParam`, and a
`keywordRest`; at the top of a program, before a `declaration` and a
`functionStmt`; and first in a program, with a blank line after it. It
stands with nothing but whitespace between it and what follows it, and no
blank line but the one after a program's first.

In a `topLevelProgram` and in a `block`, a line break outside every unclosed
delimiter and every comment ends the statement it follows and stands for a
`;` (see [top-level programs](#top-level-programs)); every other line break is
whitespace. An `import` comes only at the top of a program: first in a
`topLevelProgram`, or first in a block without braces, as `flan` runs one
(see [imports](#imports)), never in a `block`; `import` begins one only
directly followed by a `{` or a word, and is not a reserved word. In a
`binding`, the `identifier` after the `:`, or the only one, is the name
bound, which is not a reserved word; so is a namespace import's
`identifier`, the namespace's name. A `namespaceRef` is a `variable` which
names a namespace import (one no declaration in a scope inside the
program's hides), and such a `variable` is only ever the start of a
`namespaceRef`: its `.` and `name` are part of the reference, and not a
`postfixed` form. A `source`'s `identifier`s and its `:` are written with
nothing between them, so that a `source` with no path ends at its `:`. A `block`'s last statement may omit its `;`. Whether a `{`
begins a `block` or a `record` is as the [blocks](#blocks) section states,
except in the [keyword forms](#keyword-forms) (an `ifExpr`, a
`namedBlock`, a `whileExpr`, a `functionExpr`), where each `{` begins a
`block`; the line breaks which end a statement end those forms too, so their
`{`s, a `functionExpr`'s `=>`, and an `else` are on the line of what comes
before them. Each keyword form (those four, a `namedBreak`, and a
`loopCall`) is a whole `expression`, not an `operand`: in parentheses, it is
a `primary`. A `break` followed by an `identifier` and a `=>` is a
`namedBreak`, and otherwise a `loopCall`. A `loopCall`'s `expression`
follows the word directly; a line break that ends a statement, or a `;`,
`}`, `)`, `]`, `,`, or `:` there, ends the form with none. A `"void"` (in a
`namedBreak` or a `loopCall`) is the word `void` followed by what would end
the form, and means no argument (the form gives `void`); a `void` followed
by anything else begins an `expression`. The `identifier` after `block`, a
`namedBreak`'s `break`, or `breaker` is not a reserved word. A `loopCall`
that is a `break` or `continue` is inside a `whileExpr`'s condition or
block (a `functionExpr` in between included), one that is a `return` is
inside a `functionExpr`'s body, and `continue` has no `expression`. A `functionExpr`'s
`identifier`s (its name, parameters, and keywords) are not reserved words,
no two of its parameters bind the same name (a `keywordRest` included), no
two `keywordParam`s have the same keyword (the first `identifier`, or the only one in the
shorthand), and its optional parameters (each a `param` with a `?`) come
after its required ones; the same goes for a
`functionStmt`, which is a statement that is a named `functionExpr` and
nothing else (with nothing after it in the statement, and not in
parentheses), and is that rather than an `expression`.
A `variable` which is an `identifier` is not the word `const`, `let`, `if`,
`else`, `block`, `breaker`, `while`, `break`, `continue`, `fn`, `return`,
`try`, `catch`, `finally`, `throw`, or `new`, nor a
word the value syntax reserves, in an expression and as a `declaration`'s
name alike. A `tryExpr` has a `catch`, a `finally`, or both. In a
`throwExpr`'s braced form, the `keywordArg`s are `cause` and `stack`, each at
most once, and no keyword spread.
In the other form of a `variable`, the `ident` directly follows the `#`.
A `statement` which begins with a `variable` followed by an `=` or a
`compoundOp` is an `assignment`; an `=` or a `compoundOp` anywhere else is
a syntax error. A `compoundOp` is one token.

## References

Flan is this project's own design; no outside specification
applies beyond the FVAL1 syntax of its literals. Its definition of forms as
method calls, and two of its operators, have precedents in other languages:

* Smalltalk-80, where an operator is a message sent to its left operand (a
  binary message, `origin + offset`), access is a message too (`frame center`,
  `list at: index put: element`), and control structures are messages whose
  receivers or arguments are blocks (`ifTrue:ifFalse:`, `whileTrue:`): the
  precedent for Flan's [transformations](#core-syntax-and-transformations) of
  the getter call, the operator forms, and the prefix operators into method
  calls. See "The Smalltalk-80 System" (the Xerox Learning Research Group,
  _BYTE_ 6(8), August 1981, pages 36 and 46) and, on the principle, Daniel
  H. H. Ingalls's "Design Principles Behind Smalltalk" (the same issue, page
  286; [text](https://www.cs.virginia.edu/~evans/cs655/readings/smalltalk.html)),
  in the issue's [archive](https://archive.org/details/byte-magazine-1981-08).
  In Smalltalk the operator is itself the message's selector, where a Flan
  form is defined as a call of a method with a name of its own (`op []`,
  `get name`); and Flan's comparison operators are calls of functions of the
  intrinsics object, not of a method of an operand.
* ECMA-262 (ECMAScript), section 13.13,
  [Binary Logical Operators](https://tc39.es/ecma262/#sec-binary-logical-operators):
  the operator `??`, whose right operand is evaluated only when it is needed,
  and which the grammar keeps from being mixed with `&&` or `||` without
  parentheses. ECMAScript's `??` yields its right operand for `null` and
  `undefined`; a `void` wrangler yields its alternative only for `void`.
* Perl's [`<=>`](https://perldoc.perl.org/perlop#Equality-Operators)
  (`perlop`, "Equality Operators"): the spelling of the trinary and
  quaternary compare operators. Perl's `<=>` returns `undef` when an operand
  is a NaN, and `<`, `<=`, `>`, and `>=` are then false, as the quaternary
  compare produces `void` for an unordered pair.
* E's [`escape` expression](http://www.erights.org/elang/blocks/escapeExpr.html)
  (erights.org, "The 'escape' Expression"), `escape <hatch> { <body> }`:
  the form and meaning of Flan's [named blocks](#named-blocks-and-break), a
  body which an escape-hatch function bound for it exits with a value, and
  which otherwise completes normally, the one primitive from which exits
  such as `return`, `break`, and `continue` are made. Flan's form is written
  `block <name> { ... }`. In E the hatch is the plain name, called as a
  function; in Flan it is invoked as `break <name> => <value>`, so that it
  does not look like a call, and `breaker <name>` names it.
