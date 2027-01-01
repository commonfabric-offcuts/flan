Blocks and control flow
=======================

## Blocks

A **block** is an expression made of statements: a `{`, statements ended as
a [top-level program](./programs.md#top-level-programs)'s are (by a line break
outside
every delimiter and comment, or by a `;`), and a `}`. Its last statement may be
a
**result**, `=>` and an expression:

<pre>
{ <i>statement</i>; ...; => <i>expression</i> }
</pre>

The block evaluates its statements in order, each once, and then its
result, and it produces the result's value; without a result, or if the
result produces none, the block [produces
`void`](./evaluation.md#producing-void). A
result marked with a `?`, <code>=> ?<i>operand</i></code>, is in a position
which [accepts `void`](./evaluation.md#producing-void); an unmarked one must
produce a value, and it is a runtime error if it does not. (A `return`, or a
`break` out of the block, is not a result, and may have no value whether or not
the result is marked.) The statements' own values are not used. A `=>` statement
anywhere but last in a block is a syntax error, and so is one in a top-level
program, which has no result. A block holds at least a statement or a result:
`{}` is the empty record, and an empty element (`{ ; }`) is a syntax error, as
in a top-level program. A block that does nothing is written `{ void }`, or
simply `void`, which is the same.

A block is a scope of its own: a name it declares (by a `const`, a
[`let`](./declarations.md#let-declarations-and-assignments), or a
[function statement](./functions.md#function-statements)) is in scope from the
statement
after the declaration through the end of the block, its result included, and
nowhere outside the block. It may declare a name which is in
scope around it, which the block's declaration then hides inside the block;
it may declare a name only once itself.

**Block or record.** A block and a record literal both begin with `{`. What
follows the `{` decides: it is a record if it is a `}` (the empty record), a
`...`, a `:` (a [shorthand
entry](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)), a
record key and a `:`, a parenthesized expression and a `:`, or an identifier and
a `,` or a `}`; it is a block otherwise, whether or not what follows is a valid
block. So `{ a: 1 }` and `{ :a }` are records, `{ a }` and `{ a, b }` are
records (not valid ones: a name alone is a reserved form, a syntax error), and
`{ a; }` and `{ a.b() }` are blocks. A reserved word is not an identifier, so
`{ void }` and `{ true }` are blocks.

```console
$ flan
> { const n = 3; => n * n }
9
> const n = 5
> { const n = 1; => n }
1
> n
5
> { stdout.printStr("printed\n") }
printed
> { a: { => 2 } }
{
  a: 2
}
> { => 1; 2 }
(entry #7):1:9: Cannot use a `=>` statement except as the last of a block.

$ fvi --no-read '1; => 2'
(program):1:4: Cannot use a `=>` statement outside a block.
```

**A stated result must be used.** A `=>` statement, or a `break` with a
value (named or a loop's), which gives the value of an expression whose
value is not used is a syntax error, since it can only be a mistake. A
value is not used where the expression is a statement of a block (not its
result); and then neither are the values of an [`if`](#if)'s blocks, nor of
a block inside such a statement, and the block of a [`while`](#while) is
never used. So `if (c) { => 1 }`, `{ => 1 }`, and `block k { break k 1 }`
as statements, and `=>` in a `while`'s block anywhere, are errors, while
`const v = if (c) { => 1 } else { => 2 }` and `=> block k { break k 1 }`
are not, nor is a `break` (named or not) or `continue` with no value. A
[top-level program](./programs.md#top-level-programs)'s statements are not this
kind
of statement: it emits their values.

```console
$ flan
> fn sign(n) {
|   if (n < 0) { => @neg } else { => @pos }
| }
(entry #1):2:19: Cannot use a `=>` statement in an `if` whose value is not used; to give the function's result, use `return`.
```

## Keyword forms

The expressions which begin with a reserved word, `if` and `else`, `block`,
`while`, `fn`, and `try` (with `catch` and `finally`), and the escapes that
`break` (named or not), `continue`, `return`, and `throw` make, follow three
rules together:

* **A `{` is a block.** A `{` after the word and what goes with it
  (<code>if (<i>test</i>)</code>, `else`, <code>block <i>name</i></code>,
  <code>while (<i>condition</i>)</code>, <code>fn
  <i>name</i>(<i>args</i>)</code>, `try`, <code>catch (<i>name</i>)</code>,
  `finally`) always begins a block, never a record (and after `throw`, a `{`
  always begins the braced form of
  [`throw`](./try-and-throw.md#errors-as-values-try-and-throw)): `if (c) {}` is
  an empty block, and `if (c) { a: 1 }` is a syntax error inside the block. A
  block is required there, but for `fn`, which takes `=>` and an expression in
  its place as well.
* **One line.** Where a line break ends a statement (in a top-level program or
  a block, outside every delimiter), it ends these forms too, so a `{` of
  theirs, and an `else`, must be on the same line as what comes before them:
  `} else {` and `} catch (e) {`, not `else` or `catch` at the start of a
  line. Inside parentheses,
  brackets, or a call's arguments, line breaks are whitespace, and the parts
  of such a form may be on separate lines.
* **Not an operand.** Such a form ends the expression it begins: nothing may
  follow it in the expression, and no operator may take it as an operand,
  unless it is in parentheses. `if (c) { => 1 }.class` and
  `1 == if (c) { => 1 }` are syntax errors; `(if (c) { => 1 }).class` is
  not. It may stand wherever an expression may otherwise: as a statement, a
  `const` value, a block's result, an argument, an array element, or a
  record value.

## `if`

An **`if`** is an expression which chooses between two others by a test:

<pre>
if (<i>test</i>) <i>block</i>
if (<i>test</i>) <i>block</i> else <i>block</i>
if (<i>test</i>) <i>block</i> else if (<i>test</i>) <i>block</i> ...
</pre>

It evaluates the test, an expression in parentheses, which must produce a
`boolean`: if it produces `void`, or a value of another class, that is a runtime
error, located at the whole of the test (if it is a block, at the block, not at
its `=>` statement's expression). If the test is `true`, the `if` evaluates the
first block and produces what it produces; if `false`, the `else` block, and
produces what that produces, or, with no `else`, `void`. Only the block the test
chooses is evaluated. A block produces a value only through its `=>` statement
(see [blocks](#blocks)), so an `if` which yields a value is written with one in
each block: `if (c) { => 1 } else { => 2 }`. `else` may be followed by another
`if` instead of a block, to choose among more than two.

An `if` is a [keyword form](#keyword-forms): its blocks are blocks, never
records, its `else` is on the line of the `}` before it (an `else` at the
start of a line is a syntax error), and it is an operand only in
parentheses.

```console
$ flan
> const n = 3
> if (n > 2) { => @long } else { => @short }
@long
> if (n == 1) { => @one } else if (n == 3) { => @three } else { => @other }
@three
> if (false) { => 1 }
> const size = if (n > 2) { => @long } else { => @short }
> size
@long
> (if (false) {} else { => 3 }).class.name
@Int
> if (1) { => 2 }
(entry #8):1:5: A test must be a `Boolean`; got a value of class `Int`.
```

## Named blocks and `break`

A **`block`** is an expression which evaluates a block that may end early,
with a value or with none; a **named `break`** ends it. Both follow E's `escape`
expression (see the [references](./README.md#references)).

<pre>
block <i>name</i> { ... }
break <i>name</i>
break <i>name</i> <i>expression</i>
</pre>

A `block` makes a new breaker, an object of class `Breaker` (see
[breakers](../../src/flan-system/skeletons/core/base/Breaker.flan)), binds it
for the block, and evaluates the block. While the block is being evaluated,
<code>break <i>name</i></code> ends it at once with `void`, and <code>break
<i>name</i> <i>expression</i></code> ends it at once with the expression's
value, which must be a value: an expression which produces none there is an
error, as for any argument, `void` itself included. A value marked with a `?`,
<code>break <i>name</i> ?<i>operand</i></code>, ends it with the operand's
value, or with `void` where the operand produces `void`, and is in a position
which [accepts `void`](./evaluation.md#producing-void). When a `break` ends a
`block`, what the `block` produces depends only on that `break`. An unmarked
`=>` in the block, which must give a value, does not apply then. Whether a
`void` is accepted from the `block` depends on the position which the `block` is
in. If no `break` is evaluated, the `block` produces what its block produces. A
`break` ends whatever is being evaluated inside the block, however deeply: the
rest of an array, a call's other arguments, an `if`, a `while`, an inner `block`
(a `break` of an outer block ends the inner `block` too, which produces
nothing). A runtime error in the block is not caught: it goes on out of the
`block`.

A `break` is named when the name of a `block` around it (in the text,
through any functions between them) follows the word `break` directly;
otherwise it is a loop's `break` (see [`while`](#while)), and what follows
is its value. Where same-named `block`s are nested, the innermost is the one
broken. A named `break` needs no loop around it. Whatever follows the name
is the value, so `break k (x)` breaks `k` with the value of `x`, and
`break k -1` breaks it with `-1`; it is ended as a loop's `break`'s value is
(see [`while`](#while)), and a `=>` after the name is a syntax error. The
value is a whole expression, a `?:` included, and a keyword form without
parentheses; a `{` there begins a record or a block expression (`break k
{ a: 1 }` breaks with the record). `void` there is an ordinary expression:
`break k void` is a [syntax error](./evaluation.md#producing-void), as `void` is
wherever a value is required, and `break k void ?? 1` breaks with `1`.

**Block names and variables.** So that a `break` followed by a name always
reads one way, a name may not be both a `block`'s and a variable's (declared
by a statement, or an argument, function name, class name, or catch name)
where both are in scope: whichever is declared second is a syntax error
(``Cannot use `<name>` as both a block's name and a variable's name where
both are in scope.``). So a misspelled block name after `break` is a loop's
`break`, whose value is an unbound variable.

**Breakers.** A <code>break <i>name</i></code> is a call of the method `break`
of the block's breaker, which is bound under the name <code>break
<i>name</i></code> (see [desugaring](./desugaring.md#escapes-and-loops)). That
is not an identifier, so the plain _name_ is not bound. `break`, `continue`, and
`return` are made the same way, with breakers bound under `break break`, `break
continue`, and `break return`. None of these names is an identifier, so no
declaration or argument written with an identifier can take one. A program can
still name one with `#ident()`, to refer to it or to declare it, with the usual
results: in a function whose body declares `const #ident("break
return") = 5`, a later `return` calls `break` on `5`, which is the runtime error
for an `int`, which has no such method. To have a breaker itself as a value, to
pass it along, say, write <code>breaker <i>name</i></code>. Once the `block`
which made a breaker has finished, a call of its `break` is a runtime error
(worded for a `return`, `break`, or `continue` by that keyword; see
[errors](./errors.md)). A breaker is an identity-bearing object, so each
evaluation of a `block` whose breaker the program refers to that way takes the
next `iota` [sequence
number](../../src/flan-system/skeletons/core/base/Iota.flan#as-a-program-runs).

A `block` and a `break` are [keyword forms](#keyword-forms). _name_ is a
[`name`](./grammar.md#productions), after `block`, `break`, and `breaker`
alike: an identifier which is not a reserved word, or `#ident(...)`.

```console
$ flan
> const items = [3, 1, 4]
> block found { if (items[1] == 1) { break found @one }; => @none }
@one
> block k { => [1, break k 9, 3] }
9
> (block k { => [1, (break k), 3] }) ?? @nothing
@nothing
> block a { => [block b { break a 1 }, 2] }
1
> block k { => (breaker k).class.name }
@Breaker
```

## `while`

A **`while`** is an expression which evaluates a block again and again, for
as long as a condition is `true`:

<pre>
while (<i>condition</i>) <i>block</i>
break
break <i>expression</i>
continue
</pre>

Before each time round, it evaluates the condition, which must produce a
`boolean`, as an `if`'s test must: if it is `true`, the block is evaluated,
and then the condition again; if it is `false`, the `while` ends, and
produces `void`. Inside the block (and the condition), `break` ends the
`while` at once, with `void`, and
<code>break <i>expression</i></code> ends it with the expression's value (which
must be a value, as with a named `break`), and <code>break
?<i>operand</i></code> with the operand's value or `void`, as with a named
`break`; `continue` ends the current time round at once, and the condition is
evaluated again. A `break` or `continue` refers to the innermost `while` around
it in the text within its own [function](./functions.md#functions): its scope
stops at a function's boundary, so a function defined within a `while` cannot
end it or go round it again (to end something from inside a function, name a
[`block`](#named-blocks-and-break) around it and <code>break <i>name</i>
...</code>). One with no `while` around it in its function is a syntax error
(``Cannot use `break` outside a loop.``, or ``Cannot use `break` here: no loop
encloses it in this function.`` when a `while` encloses the function), and
so is a value after `continue`. A `break`'s value follows the word directly, a
whole expression, a `?:` included, and a keyword form without parentheses,
and `void` there is an ordinary expression, as after a named `break`'s name
(see [named blocks](#named-blocks-and-break)). What ends the `break` ends it
with
`void`: the end of the text, a `;`, a `}`, `)`, `]`, `,`, or `:`, or,
where a line break ends a statement, a line break. So a `break` followed by a
line break breaks with `void`, and the next line is a statement of its own. A
`=>` directly after `break` is a syntax error. A `while` and these words are
[keyword forms](#keyword-forms).

A `while` is made of an outer [`block`](#named-blocks-and-break), which `break`
ends; a [loop](./ast/LoopAst.md) in that, which repeats forever; and an inner
`block` in the loop, which `continue` ends (see
[desugaring](./desugaring.md#escapes-and-loops)). Since each time round
evaluates the inner `block`, each has a new breaker (see
[breakers](../../src/flan-system/skeletons/core/base/Breaker.flan)). To end an
outer `while` from an inner one, name a `block` around it: there is no other
syntax for it.

```console
$ flan
> while (false) { stdout.printStr("never\n") }
> block done { while (true) { while (true) { break done @outer } } }
@outer
> const v = while (true) { break @value }
> v
@value
> continue
(entry #5):1:1: Cannot use `continue` outside a loop.

$ printf '3 1 4' | flan --eval 'import { RewindableInputStream } from core:base
import { debug, fval1 } from core:dataFormats

const reader = fval1.reader(new RewindableInputStream(stdin))

while (true) {
  const v = reader.read() ?? (break)
  if (v == 1) { continue }
  debug.write(stdout, v)
}'
3
4
```

With a [`let`](./declarations.md#let-declarations-and-assignments) variable, a
`while` can
carry a value from one time round to the next, and so compute over as many
items as it likes, well past what [recursion](../limits.md#recursion-depth)
is guaranteed to reach:

```console
$ flan
> const xs = [3, 1, 4, 1, 5, 9, 2, 6]
> let sum = 0
> let i = 0
> while (i < xs.length) {
|   sum = sum + xs[i]
|   i = i + 1
| }
> sum
31
```

The same visit over an array's elements (or a string's, a `blob`'s, or a
record's properties) is the method
[`forEach`](./shared-methods.md#the-visiting-methods), which calls a
function with each index (or key) and value, skipping holes. A `break` or
`continue` in that function is a syntax error, since its scope stops at the
function (to stop early, name a `block` around the call and `break` it):

```console
$ flan
> let sum = 0
> [3, 1, 4, 1, 5, 9, 2, 6].forEach(fn (-, v) { sum = sum + v })
> sum
31
```

Its companion `map` makes a value of the same type from the function's results,
as in `[1, 2, 3].map(fn (-, v) => v * 2)`, and `filter` keeps the entries of a
record or an array for which the function yields `true`, as in
`[1, 2, 3].filter(fn (-, v) => v != 2)`.

## Unreachable statements

A statement in a block is **unreachable** if a statement before it in the same
block can't complete normally, so that it could never run. An unreachable
statement is a syntax error, even in code which itself never runs. Any kind of
statement can be unreachable: an expression, an assignment, a declaration, a
function or class statement, or a `=>`. So can a statement at the top level of a
program or of a module.

```console
$ flan
> fn f(x) { return x; stdout.printStr("done") }
(entry #1):1:21: Unreachable statement: the statement before it cannot complete normally.
> fn sign(n) {
|   if (n < 0) { return @negative } else { return @positive }
|   return @zero
| }
(entry #2):3:3: Unreachable statement: the statement before it cannot complete normally.
```

One mistake which this rule finds is a value which was meant for a `return` or a
`break`, but which is on the next line. A line break after the word ends the
`return`, so the value is a statement of its own. The message for that case has
the cause:

```console
$ flan
> fn pair(x) {
|   return
|     [x, x]
| }
(entry #1):3:5: Unreachable statement: a value for the `return` before it must begin on the same line as that `return`.
```

To turn off the rest of a function for a while, as when debugging, use
`if (true) { return }`. What follows it is not unreachable, since the parser
does not look at the test of an `if`.

An entry of an interactive session is a program of its own. A `throw` in one
entry does not make the next entry unreachable.

### Statements which cannot complete normally

A statement **can complete normally** if the statement after it can run next.
The parser decides that by the form of the code, by rules which are close to
Java's (_The Java Language Specification_, [section
14.22](https://docs.oracle.com/javase/specs/jls/se21/html/jls-14.html#jls-14.22),
"Unreachable Statements"). These cannot complete normally:

* A `return`, a `break`, a `continue`, or a `throw`.
* An `if` with an `else`, where neither block can; or a
  [conditional](./operators.md#the-conditional-operator), `a ? b : c`, where
  neither `b` nor `c` can.
* A `try` whose `finally` cannot; or whose body cannot, and whose `catch`, if it
  has one, cannot either.
* A `while (true)` which no `break` in it can end.
* A block which has a statement that cannot, unless it is a [named
  block](#named-blocks-and-break) which a `break` in it can end.

A `break` in the body or the `catch` of a `try` whose `finally` cannot complete
normally does not end anything, since the `finally` ends the `try` in some other
way first. But code which may run later, after the `try`, may still end
something. So these count, even there:

* A [`breaker`](#named-blocks-and-break) which is used as a value, since it may
  be called at any time.
* A `break` in a function, which may be called at any time.
* A `break` in a class, but for one in what runs only as the class is made. That
  is its superclass expression, and for a `final` class, its [static
  initialization](./initialization.md#class-initialization). The static
  initialization of any other class runs again as each class under it is made.

Any other statement can complete normally:

* The only condition which the parser looks at is that of a `while`, and only
  for whether it is the word `true`. (Java does not look at that of an `if`
  either. For a `while`, it looks at any constant expression, such as `1 == 1`,
  and the body of a `while (false)` is unreachable in Java.)
* It does not look for a `throw` or a `return` within an expression, as in
  `f(throw p)`.
* It does not consider what a call does, as when a function always throws.

These rules also decide where a path through a constructor ends (see [definite
assignment](./initialization.md#definite-assignment)).

An [AST given as data](./ast/from-data.md) may have an unreachable statement. It
never runs.

## Errors

The syntax errors of blocks and control flow, each with where it is located. See
[syntax errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot use a `=>` statement except as the last of a block.`` -- A
  [block](#blocks)'s `=>` statement, its result, followed by
  anything but an optional `;` and the block's `}` (or the end of the text,
  for a block without braces). Located at what follows.
* ``Cannot use a `=>` statement outside a block.`` -- A `=>` statement in a
  top-level program, which has no result. Located at the `=>`.
* ``Cannot use a `=>` statement in an `if` whose value is not used.``;
  ``Cannot use a `=>` statement in a block whose value is not used.``;
  ``Cannot use a `=>` statement in `block <name>`, whose value is not
  used.``; ``Cannot use a `=>` statement in the block of a `while`, whose
  value is never used.``; ``Cannot use a `=>` statement in a `try` whose
  value is not used.``; ``Cannot use a `=>` statement in the `finally` of a
  `try`, whose value is never used.`` -- A `=>` statement which gives the
  value of an expression whose value is not used (see
  [blocks](#blocks)): an `if`, a `try`, a block, or a named
  `block` which is a statement (or inside one, as an `if`'s blocks and a
  `try`'s body and handler are), the block of a `while`, or a `try`'s
  `finally`. Where the expression is the last statement of a function's
  body, which has no `=>` of its own (a declaration earlier in the body
  included), the message ends ``; to give the function's result, use
  `return`.`` in place of its `.`. Located at the value after the `=>`.
* ``Cannot `break` with a value out of a `while` whose value is not
  used.``; ``Cannot `break <name>` with a value out of `block <name>`,
  whose value is not used.`` -- A `break` with a value whose `while` or
  named `block` is a statement, whose value is not used. Located at the
  `break`.
* ``Cannot use `else` except after the `}` of an `if`, on the same line.``
  -- The word `else` where an expression should begin: in particular, one which
  begins a line after the `}` of an [`if`](#if)'s block, since the line break
  ended the `if` (and its statement) there. Or an `else` directly after the `}`
  of an `if`, a [`while`](#while), or a [`try`](./try-and-throw.md) which it
  cannot go on with, such as a second `else`. Located at the `else`. Anywhere
  else in an expression, as in `1 else { 2 }`, an `else` is an unexpected token.
* ``Cannot use an `if` as an operand without parentheses.`` -- An
  [`if`](#if) with an access or a binary operator after it, or as
  the operand of an operator (`if (c) { => 1 }.class`,
  `1 == if (c) { => 1 }`, `!if (c) { => true }`): an `if` ends the expression
  it begins, and is an operand only in parentheses,
  `(if (c) { => 1 }).class`. Located at what follows the `if`, or, for an
  operator before it, at the `if`.
* ``Cannot use a `block` as an operand without parentheses.`` -- The same,
  for a [`block`](#named-blocks-and-break), which likewise ends
  the expression it begins.
* ``Cannot use a `while` as an operand without parentheses.`` -- The same,
  for a [`while`](#while), and, with `break`, `continue`, or
  `return` in place of `while`, for those (a named `break` included).
* ``Cannot use `<word>` outside a loop.`` -- A `break` (not a named one) or
  `continue` (_word_) with no [`while`](#while) around it, in
  its condition or block. Located at the word. When the `break`'s value is
  just the name of a [`block`](#named-blocks-and-break) around
  it (in parentheses, without which the `break` is a named one), the
  message instead ends ``; to
  break the block `<name>`, write `break <name> <value>` or `break
  <name>`.`` Found once the whole text is parsed, so a syntax error later
  in the text is reported first.
* ``Cannot use `<word>` here: no loop encloses it in this function.`` -- A
  `break` (not a named one) or `continue` (_word_) in a function with no
  [`while`](#while) around it within the function, though one
  encloses the function: an unnamed `break`'s or `continue`'s scope stops at
  a function's boundary. Located at the word. (A named `break` reaches out
  of a function.) Found once the whole text is parsed, as the one above
  is.
* ``Cannot give a value to `continue`.`` -- A `continue` followed by
  anything but what ends it (see [`while`](#while)). Located at
  what follows the word.
* `Unreachable statement: the statement before it cannot complete normally.` --
  An [unreachable statement](#unreachable-statements). Located at the statement:
  for a declaration, at its first word, but not at an `unused` or `export`
  before it; for a `=>`, at the value after it; for an expression in
  parentheses, inside them, as at the `1` of `return; (1)`. Of several, the first
  in the text is reported.
* ``Unreachable statement: a value for the `<form>` before it must begin on the
  same line as that `<form>`.`` -- The same, where the statement before it is a
  `return`, a `break`, or a named `break` (_form_ <code>break
  <i>name</i></code>) which a line break ended, so that it has no value, and the
  unreachable one is an expression. Located likewise.
* ``Cannot use a `=>` after `<form>`: write `<form> <value>`.`` -- A
  `break`, a named `break` (_form_ <code>break <i>name</i></code>), or a
  `return` followed directly by `=>`: its value follows it directly.
  Located at the `=>`. (Where a `return` may have no value, the error is that of
  a `return` with one.)
* ``Cannot use `<name>` as both a block's name and a variable's name where
  both are in scope.`` -- A [`block`](#named-blocks-and-break) named as a
  variable in scope around it is, or a variable (declared by a statement,
  or an argument, function name, class name, class member, or catch name)
  named as a `block` around it is. Located at the second name.
