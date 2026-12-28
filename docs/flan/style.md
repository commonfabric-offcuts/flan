Flan code style
===============

How to write Flan so that it reads alike wherever it is written: in a
program, in a one-liner on a command line, and in the system's own Flan
(the modules in `src/flan-system/`). Where the language settles a point,
this page follows it and says so; where the language leaves a choice, this
page makes one. Consistency is most of the point: a reader who knows these
conventions reads every Flan file the same way.

These are conventions, not rules of the language. No tool checks them yet,
and a program that departs from them means the same as one that follows
them.

## Statements and semicolons

* **One statement per line, and no `;` at the end of a line.** A line break
  outside every delimiter ends a statement (see
  [top-level programs](./programs.md#top-level-programs)), so a `;` there adds
  nothing. So write one only where it is necessary.
* **A `;` is for statements that share a line,** and it is necessary only
  there: a one-liner on a command line (`fvi`, `flan --eval`), or a short
  block written on one line, `{ found = xs[i]; break }`.
* **No `;` before a `}`,** and none ending a program: the language allows
  them, and they add nothing.

```console
$ flan --eval 'const xs = [3, 8, 5]
let total = 0
let i = 0
while (i < xs.length) {
  total += xs[i]
  i += 1
}
=> total'
16

$ flan --eval 'const n = 3; => n * n'
9
```

## Layout

* **Indent by two spaces** for each level of braces, brackets, or
  parentheses which spans lines, and never with tabs.
* **A `{` is on the line of what it belongs to,** as the language requires
  of the [keyword forms](./blocks.md#keyword-forms): `if (c) {`,
  `while (c) {`, `fn f(x) {`. The matching `}` is on a line of its own, at
  the indentation of the line which opened it, and `} else {` is one line
  (an `else` at the start of a line is a syntax error).
* **A short block may be one line,** with a space inside each brace:
  `{ => x }`, `if (n < 0) { return @negative }`.
* **Lines are at most 80 columns,** comments included.
* **Spaces:** one around each binary operator (`a + b`, `x ?? 0`) and each `::`
  (`n :: Int`), after
  each comma, and after the `:` of a record entry or a keyword argument
  (`{ a: 1 }`, `f(unit: @cm)`); none after a prefix operator (`!done`,
  `-n`), none between a function's name and its `(`, and none inside the
  brackets of an array (`[1, 2]`). A word and its parenthesis are apart:
  `if (`, `while (`, and `fn (` for a function with no name.

## Long expressions

A line break outside every delimiter ends the statement, so an expression
continues onto another line only inside a delimiter: in parentheses, or in
the brackets or braces it already has.

* **Break before an operator** (or a `.`), which then leads the next line,
  indented two spaces more than the line it continues.
* **A list that does not fit** (arguments, elements, entries) has one item
  per line, and its closing delimiter on a line of its own.

```console
$ flan
> const width = 120
> const isWide = ((width > 100)
|   && (width <= 10000))
> isWide
true
> const totals = [
|   [1, 2, 3].length,
|   { a: 1, b: 2 }.keys().length
| ]
> totals[0] + totals[1]
5
```

## Names

* **camelCase** for variables, functions, arguments, keywords, record
  keys, and symbols, and for a `const` inside a function or a block, or at
  a program's top level: `columnCount`, `@notTerminal`.
* **UPPER_SNAKE_CASE** for a module's and a class's constants: a `const` at
  the top level of a module (a
  [system Flan module](../../src/flan-system/README.md)'s, say), and a
  class's `static const`: `MAX_WIDTH`, `Point.ORIGIN`. A program's own
  top-level `const`s (a one-liner's, a script's) are its working values,
  not constants of a module, and are camelCase.
* **A guard bound by a `const` is capitalized, as a class's name is,** at every
  level, a module's and a function's alike, since it stands where a class does,
  after `::`: `const Mode = oneOf(@light, @dark, name: @Mode)`. A guard made by
  [`core:guards`](../../src/flan-system/skeletons/core/guards.flan) is given
  that name as its `name:` too, which its errors then show.
* **A tag** is a dotted, lowercase prefix and a capitalized name, with a
  version: `my.app.Problem@1`. The `core.` prefix is the system's own.
* **Whole words,** but for two abbreviations: `opt` for "optional" and
  `arg` for "argument" (`optKeyword`, `keywordArgs`).
* **A `boolean` reads as a yes or no:** `isTerminal`, `hasColor`. A boolean
  option, keyword argument, or options-record key is named so that leaving
  it out means `false`: `incrementalWrites`, which is `false` by default.
* **A fallback is named with `else`** and what it gives:
  `nameElseNone`, not `nameOrNone`.
* **A function that makes a value is named for the value**
  (`palette(...)`); `...Of` names one that gets something of its argument
  (`widthOf(facts)`).
* **Units are singular** in a name: `sec`, not `secs`.

## `const` and `let`

* **`const` unless the variable is assigned later.** A `let` tells the
  reader to look for the assignments.
* **<code>let ?<i>name</i></code> with no value** only for a variable which an
  assignment gives one later, such as a search's result.

```console
$ flan
> let ?found
> const xs = [3, 8, 5]
> let i = 0
> while (i < xs.length) {
|   if (xs[i] > 4) { found = xs[i]; break }
|   i += 1
| }
> found ?? @none
8
```

## Functions

* **A named function is a function statement,** <code>fn <i>name</i>(...)
  ...</code>, rather than <code>const <i>name</i> = fn (...) ...</code>.
* **A body which is one expression is written with `=>`,** even when the
  expression spans lines: `fn half(n) => n / 2`. One which is an `if`, a
  `try`, or a block is written as
  [Results and early exits](#results-and-early-exits) says.
* **A shorthand wherever there is one.** A keyword argument passing a
  variable of its own name is `:unit`, not `unit: unit` (and `:?unit`, not
  `unit: ?unit`), in a call, a template hole's keywords, and a braced
  `throw`, and so is a record's entry, `{ :unit }`; a keyword argument
  declaration binding the name of its keyword is `:unit` (and `:?unit`), not
  `unit: unit`; and an import binding a name under that name is `{ json }`,
  not `{ json: json }`.
* **An argument which is not read is `-` in a function expression, and
  marked `unused` elsewhere.** A callback's index, say, is a
  [placeholder](./functions.md#placeholder-arguments): `xs.map(fn (-, x)
  => x * 2)`, and an optional one is `?-`. A function statement's, a
  method's, or a constructor's keeps its name, which documents what the
  function takes: `fn onClick(unused event) { ... }`, and `unused ?name` (or
  `unused name :: ?String`) for an optional one.

```console
$ flan
> fn half(n :: Int) :: Int => n / 2
> half(10)
5
> fn sizeOf(w :: Int, :unit :: Symbol) :: String => `${w} ${unit}`
> const unit = @cm
> sizeOf(2, :unit)
"2 @cm"
> { :unit }
{
  unit: @cm
}
```

## Guards and their docs

A function states what it takes and what it gives in two places, which go
together: its guards, which the runtime checks on each call, and its doc
comment, which a reader and the tools read. Both are best practice for a
function and a method, in a program and in a module alike.

* **Guard each argument and the result as closely as the language allows:** with
  a class, where the value is of one (`n :: Int`, `:: String`, or a class the
  program defines); with a guard from
  [`core:guards`](../../src/flan-system/skeletons/core/guards.flan), bound by a
  `const`, where it is one of a few values (`oneOf`), of one of a few kinds
  (`union`), or an array of one kind (`arrayOf`); with a [`?` before the
  guard](./guards.md#guards-which-allow-void) (`h :: ?Int`, `:: ?Int`) for an
  argument or a result which may be `void`; and with [`::
  void`](./functions.md#-void-results) for a function called for its effect.
  Leave a guard off only for an argument or a result which may be any value, and
  for an argument which the function checks itself to throw a problem of its
  own.
* **Document each argument and the result** in the function's doc comment,
  in its [`* args:` and `* returns:`](./doc-comments.md#arguments-and-result).
* **A function expression given as an argument needs neither,** a
  callback such as the `fn (-, x) => x * 2` of `xs.map(fn (-, x) => x * 2)`:
  the function it is passed to states what it takes and gives.
* **Tests follow it in part.** A test's Flan (a unit test's, or a
  conformance case's) gives a function a result guard by default, leaving
  one off only where that is essential to what the test checks; it has
  argument guards as the test needs them; and it has no doc comments,
  which in a test are more distraction than help, unless they are what it
  tests. This guide as a whole applies most to a test's Flan stored as a
  file (a `.flan` file of a conformance case, a fixture file), and
  much less to the one-line programs on its command lines (`fvi '...'`,
  `flan --eval '...'`), which need not follow it.
* **The manual's examples follow it** wherever guards and docs do not hide
  what an example shows: a one-liner showing an operator has none.

```console
$ flan --eval 'import { oneOf } from core:guards

---
A side of a box.
---
const Side = oneOf(@top, @right, @bottom, @left, name: @Side)

---
The width of the border of a box on one side.

* args:
  * box: The box: a record of the width of its border on each side, by
    side.
  * side: The side.
* returns: The width, `0` for a side the box does not give.
---
fn borderOf(box :: Record, side :: Side) :: Int => box[side] ?? 0

---
Writes the widths of the border of a box, a line per side.

* args:
  * box: The box, as `borderOf()` takes it.
---
fn show(box :: Record) :: void {
  [@top, @right, @bottom, @left].forEach(fn (-, side) {
    stdout.printStr(`${side.string}: ${borderOf(box, side)}\n`)
  })
}

show({ left: 2, top: 1 })
=> borderOf({ top: 1 }, @middle)'
top: 1
right: 0
bottom: 0
left: 2
(program):32:4-32: The value must be accepted by `Side`; got a value of class `Symbol`.
```

## Classes

* **A class's members come in this order:** its instance variables, its
  constructor, its public methods, and its helper functions, with a blank
  line between those groups.
* **A static variable which needs more than an expression is assigned by the
  class's static block,** rather than by a static method called from
  its initializer; and a static variable with a plain value has an
  initializer, rather than a static block.
* **An instance variable supplied by a constructor's argument is named like
  that argument,** `constructor(x, y) {}`, rather than bound from an
  argument of another name.
* **A class's name is capitalized** (`Point`), as the built-in classes'
  are; its members' names are as a variable's and a function's.
* **Another object's state is read through its methods,** `other.getX()`:
  there is no other way.

```console
$ flan
> class Point {
|   const x
|   const y
|
|   constructor(x :: Int, y :: Int) {}
|
|   public getX() :: Int => x
|   public getY() :: Int => y
|   public plus(other :: Point) :: Point => new Point(
|     x + other.getX(),
|     y + other.getY()
|   )
| }
> const sum = new Point(1, 2).plus(new Point(3, 4))
> sum.getX()
4
> sum.getY()
6
```

## Results and early exits

* **A function's result is given with `return`.** Where a `=>` and a
  `return` would end the same call with the same value, as the last
  statement of a function's body does, write `return`: `return total`, not
  `=> total`. Flan is functional at heart, but it aims to be familiar to
  readers of JS, whose style is the C family's procedural one.
* **A result chosen among the parts of a construct is a `return` in each part.**
  The parts of some constructs can each give a value with `=>`, as an `if`'s
  blocks can, and a `try`'s body and its `catch`. Where a function's body ends
  with such a construct, write it as a statement, with a `return` of the
  function's result in each part, and not as the value of a `=>` or a `return`.
  For an `if`, write a block with a `return` for each case but the last, and
  then a `return` of the last one, as the JS code in this project does. When the
  choice fits on a line, write one `return` of a
  [conditional](./operators.md#the-conditional-operator) instead
  (`return (n > 0) ? n : 0`). For a `try`, write a `return` in its body and one
  in its `catch`. An `if` statement whose blocks end with `=>` is a [syntax
  error](./blocks.md#blocks), since its value would not be used.
* **A body which is one expression keeps its `=>`:** `fn half(n) => n / 2`
  has no block, so nothing here applies to it. One which is such a
  construct follows the rule above: an `if` is a conditional when the choice
  fits on a line, `fn sign(n) => (n < 0) ? @neg : @pos`, and is otherwise, as
  a `try` is, a block body with a `return` in each part. One which is a
  block, `fn () => { ...; => x }`, is a block body with a `=>` before it,
  and is written as one: `fn () { ...; return x }`.
* **`=>` stays where `return` would end something else,** or where there is
  no `return`:
  * a block's value inside an expression,
    `const y = { const t = x * 2; => t + 1 }`: a `return` there would end
    the whole function, not the block;
  * an `if` or a `try` used as an expression inside a larger one, such as
    a declaration's value,
    `const r = try { => f() } catch (unused e) { => @failed }`;
  * a named block's value, `break k v`;
  * the top level of a `flan` program, of an `fvi` program, and of a
    [system Flan module](../../src/flan-system/README.md), whose result
    is its last `=>`. A `return` there is a syntax error, ``Cannot use
    `return` outside a function.``, `fvi`'s top level included, though it
    runs as a function of `it`.
* **A block's value is its `=>` statement,** last in the block. The
  statements before it are not the value: `{ 1 }` produces `void`.
* **A `return` or a `break` has its value on the same line as the
  word:** a line break right after the word means no value, as in JS.

```console
$ flan
> fn clamp(n :: Int) :: Int {
|   if (n < 50) {
|     return 50
|   } else if (n > 100) {
|     return 100
|   }
|
|   return n
| }
> clamp(7)
50
> clamp(70)
70
> clamp(700)
100

$ flan
> fn sizeOf(xs :: Array) :: Symbol {
|   if (xs.length == 0) {
|     return @empty
|   }
|
|   const n = xs.length
|
|   return (n > 2) ? @many : @few
| }
> sizeOf([])
@empty
> sizeOf([1])
@few
> sizeOf([1, 2, 3])
@many

$ flan
> fn parsed(text :: String) {
|   try {
|     return dataFormats.fval1.parse(text)
|   } catch (e) {
|     if (e.problem.tag != @core.problem.NotWellFormed@1) {
|       throw e
|     }
|
|     return @malformed
|   }
| }
> parsed("12")
12
> parsed("[1,")
@malformed

$ flan
> fn total(x :: Int) :: Int {
|   const y = { const t = x * 2; => t + 1 }
|
|   return x + y
| }
> total(5)
16
```

## Operators and comparisons

* **`==` and the other intra-type comparisons by default.** Comparing two
  values of different types with them is an error, which catches a mistake;
  [`:==:`](./comparing.md) and the other inter-type comparisons
  are for a value whose class may vary on purpose, such as one which is an
  `int` or a symbol (`width :!=: @auto`).
* **Parentheses around a comparison** which is the operand of `&&` or `||`,
  or a conditional's test: `(n > 0) && (n < 10)`, `(n > 0) ? n : 0`. The
  language does not need them there; they show the parts at a glance.
  Operators of two [clusters](./operators.md#operator-clusters) need them
  anyway. `instanceof` stands beside `&&` and `||` as a comparison does, so
  the same goes for it: `(x instanceof Error) && …`.
* **`x instanceof C` to ask whether a value is of a kind**, which a class
  under `C` satisfies too; `x.class == C` only when the exact class is the
  point.
* **`x :==: null` to ask whether a value is `null`,** and `x :!=: null` for
  the negation, rather than `x instanceof Null`; and the same for
  `undefined`. Each is the only value of its class, so the comparison asks
  the same thing more plainly, and it is `:==:` because the value's class
  varies on purpose there.

## `void` and `?`

* **Accept `void` only where it is meant,** and give a default where it is
  read: `tty[@width] ?? @auto`.
* **`x?` asks whether there is a value;** <code>x ?? <i>default</i></code> gives
  one in its place.
* **Pass a maybe-`void` value on with `?`** (`f(?x)`, `label: ?l`) rather
  than testing it and calling twice.
* **<code>const ?<i>name</i></code> and <code>let ?<i>name</i></code>** (or with
  a guard, <code>const <i>name</i> :: ?<i>guard</i></code>) mark a variable
  which may hold `void`; a plain `const` is the default.

## Errors

These rules are provisional, as errors as values are new.

* **Tag a problem under a prefix of your own,** as tags are generally
  (`#myTool.problem.BadInput@1 { ... }`), never `core.`, and give it the
  facts a reader needs as its payload's fields, not a message: the message
  is for whoever renders the problem.
* **Throw a pickle; keep `cause` and `stack` out of it.** A new error's
  cause and stack go in the braced form, <code>throw { <i>problem</i>, :cause
  }</code>.
* **Make an error with `new` only to keep or pass it before it is thrown**
  (<code>new Error(<i>problem</i>, :cause)</code>): an error to throw at once is
  a `throw` of its problem, whose stack then starts at the `throw`.
* **Catch narrowly:** a `try` around the one call which may fail, and a
  handler which looks at `e.problem` and throws `e` again when it is not one
  it handles.
* **Use `finally` to undo what the body did,** not to give a value: its value is
  never used.

## Records and arrays

* **A record's property is read with a symbol key,** `r[@name]`: a record's
  keys are symbols, and the string form (`r["name"]`) is there for
  familiarity.
* **Keys are written unquoted** where the syntax allows: `{ name: 1 }`.
* **A literal which fits stays on one line,** with a space inside each
  brace of a record (`{ a: 1, b: 2 }`) and none inside an array's brackets
  (`[1, 2]`). One which does not has an entry per line.
* **Build a changed record or array with a literal,** not a method:
  `{ ...r, b: 2 }` rather than `r.with(@b, 2)`, and `[...xs, x]` rather than
  `xs.append(x)`; likewise `{ ...a, ...b }`, `[...xs, ...ys]`, and
  `{ ...r, a: delete }`. The spread comes first, since a later entry wins.
  A method is for what a literal cannot say plainly, such as removing keys
  which are computed (`r.without(...keys)`), and for the end of a chain of
  calls (`xs.map(f).append(y)`). It is also for where a value of the wrong
  class is to be an error, since a spread
  [converts its operand](./operators.md#spreads-and-as).
* **Entries are in key order** where order carries no meaning, as a record
  is written out; one entry per line may line up its values in a column.
* **No trailing comma:** it is a syntax error, in every list
  (`Trailing comma not allowed.`).

```console
$ flan
> const r = { a: 1, b: 2 }
> r[@a] + r[@b]
3
> r
{
  a: 1,
  b: 2
}
> { ...r, b: 3 }
{
  a: 1,
  b: 3
}
```

## Strings and templates

* **Strings are in double quotes,** the only way to write them.
* **A [template](./templates.md#templates)** builds a string from parts,
  rather than a chain of concatenations.
* **A multi-line string or template ends with a `-` only where its last
  newline would make a difference,** such as in a text which is compared
  exactly with one that has no newline at its end. For example, a program's text
  means the same with or without that newline, so a multi-line string which
  holds one ends without a `-`.

```console
$ flan
> const name = "Flan"
> `hello, ${name}`
"hello, Flan"
> const program = dataFormats.flanCode.parse("""
|   const n = 3
|   => n * n
|   """)
> vats.make(program).init()
9
> `$debug{[1, 2], layout: @indented}` == """
|   [
|     1,
|     2
|   ]
|   -"""
true
```

## Comments

* **`//` comments,** on lines of their own, above what they are about;
  `/* ... */` only inside a line.
* **A file-level definition has a [doc comment](./doc-comments.md#doc-comments)
  above it** saying what it is or does: each function, and each constant
  whose meaning its name does not carry; and a function's documents its
  arguments and result, as [guards and their docs](#guards-and-their-docs)
  has it. A function defined in a block, such as a helper nested in a
  function's body, has one too. Use `//` comments for what is about the code
  rather than what it defines. (Provisional.)
* **Full sentences, dry and literal:** what the code is and does, not its
  history and not a story about it.

## File layout

* **A doc comment at the top,** with a blank line after it, says what the
  file is for.
* **[Imports](./imports.md#imports) first,** as the language requires,
  one per source. The [declaration of a
  project](./imports.md#declaring-a-project), if the program has one, is before
  them, on a line of its own. So is each [export of a
  module](./imports.md#exporting-a-module), after that, one to a line, with a
  blank line after the last.
* **Import names, or a namespace, by how they read.** Import a source's
  names (`import { json } from core:dataFormats`) when the program uses a
  few of them, often; import the source as a namespace
  (`import formats from core:dataFormats`) when it uses several, or when
  the source's name helps the reader (`formats.json` says where `json` is
  from). (Provisional.)
* **Name the classes the
  [universal prelude](./imports.md#the-universal-prelude) holds
  bare** (`x as Float`, `x instanceof Record`, `new Error(p)`), not through
  `base.`, and never import them: every program has them.
* **A one-liner relies on the
  [command-line prelude](./imports.md#the-command-line-prelude);
  a file imports what else it uses.** A program given on a command line
  (`fvi '...'`, `flan --eval '...'`) has the prelude's imports, and may not
  import their names again; a program in a file, which has only the
  universal prelude, imports every other name it uses.
* **Then constants, then functions,** each with a blank line before it, and
  then the statements the program runs; in a module, its result, last.
* **One blank line** separates the parts of a function body that do
  different things; never two in a row.

The source of the system's [tty policy
module](../../src/flan-system/ttyPolicy.flan) is written this way.
