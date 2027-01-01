Declarations and assignments
============================

## `const` declarations

A **`const` declaration** is a statement, not an expression: the word
`const`, a name, an `=`, and an expression.

<pre>
const <i>name</i> = <i>expression</i>
const <i>name</i> :: <i>Guard</i> = <i>expression</i>
const ?<i>name</i> = <i>expression</i>
const <i>name</i> :: ?<i>Guard</i> = <i>expression</i>
</pre>

It evaluates the expression and binds the name to its value, and it yields no
result of its own. It stands only where a statement does, in a statement
sequence or a block: `const` inside an expression (in parentheses, in an array,
among
arguments, and so on) is a syntax error, and so is a declaration given where
one expression is wanted.

* **The name** is a [`name`](./grammar.md#productions), as everywhere a
  name is declared: an identifier (not a string), and not a
  [reserved word](./grammar.md#reserved-words), which names no variable; or
  [<code>#ident("<i>name</i>")</code>](./expressions.md#expressions), which
  declares any name at all, those included: `const #ident("a b") = 1` and
  `const #ident("void") = 2`, each then referred to by the same form.
* **The expression** is any expression, to the end of the statement: in
  `const x = a ?? b`, the name is bound to what the whole `void` wrangler
  produces. It must produce a value: one which
  [produces `void`](./evaluation.md#producing-void) is a runtime error, unless
  the
  declaration is optional (below).
* **An optional declaration**, <code>const ?<i>name</i> =
  <i>expression</i></code>, binds the name to `void` where the expression
  produces `void`, as an omitted [optional argument](./functions.md#functions)
  is bound: a reference to it then produces `void`. So the reference is an error
  where a value is required, and is instead used with `??` (`x ?? 0`), in a
  [presence test](./operators.md#the--operator) (`x?`), or as an [optional
  argument](./expressions.md#expressions) (`f(?x)`). The `?` marks the name as
  one which may be `void`, as it does an argument's, and goes before the guard
  of a declaration which has one (see [guards which allow
  `void`](./guards.md#guards-which-allow-void)). Where the expression produces a
  value, the declaration is like any other. A [module](./imports.md#modules)
  cannot export one.
* **Scope.** The name is in scope in the statements after the declaration,
  through the end of the sequence, and nowhere else. It is not in scope in the
  statements before it: a variable of that name there refers to whatever
  binding is in scope there, and with none it is an unbound variable.
* **Guard.** A `const` declaration (including `unused const`, and `export const`
  in a module) may carry a [guard](./guards.md) after its name: <code>::
  <i>name</i></code>, or, for an optional declaration, <code>::
  ?<i>name</i></code>. When the declaration runs, the guard is evaluated first,
  just before the initializer: an unbound name or a guard that produces `void`
  fails right there at the guard (even on `const x :: ?G = void` and before the
  initializer runs). After the initializer is evaluated and before the name is
  bound, its value is checked by calling
  <code><i>Guard</i>.assertAccepts(<i>value</i>)</code>. On an optional
  declaration (`const x :: ?G = e`), a `void` initializer skips the check, as an
  omitted [optional argument](./functions.md#argument-guards) does, so a guard
  whose value is not a guard (such as `const bad = 42; const x :: ?bad = void`)
  is found only when a value is checked. A failed check throws whatever
  `.assertAccepts()` throws (for a class, `NotAccepted`), located at the guard;
  a declaration marked `unused` is still checked. The guard's name resolves in
  the same scope as the expression, so the declared name itself is not available
  there (`const G :: G = ...` is the same own-declaration error as using `G` in
  its initializer). Writing `:: void` on a declaration is a syntax error (a
  declaration binds a value). `const` class member variables (instance and
  static) also take a guard, checked wherever the member is assigned (see
  [instance variables](./classes.md#instance-variables) and [static
  variables](./classes.md#static-variables)).
* **Not in its own expression or guard.** A declaration's guard and expression
  may not use the name it declares, as a variable or in an
  [assignment](#let-declarations-and-assignments), not even within a function or
  a class which the expression makes. Such a use is a syntax error, whether or
  not a binding around the declaration has the name. A binding inside the
  expression which has the name hides it there, as anywhere: an argument, a
  declaration in a block, or a named function's own name, by which a
  function bound by a declaration calls itself
  (`const fact = fn fact(n) => ...`). A
  [function statement](./functions.md#function-statements) calls itself by
  the name it declares.
* **One declaration of a name per sequence.** A second declaration of a name
  in the same sequence, by a `const`, a
  [`let`](#let-declarations-and-assignments), or a [function
  statement](./functions.md#function-statements), is a syntax error.
* **Shadowing.** A declaration may give a name which the environment already
  binds, such as `it` or `stdout`: from the next statement on, the name
  refers to the declaration's value.

Flan's scoping is **lexical**: a variable refers to the binding which is in
scope at the place in the text where the variable is written, which is the
nearest declaration of its name before the statement it is in, or else the
environment's binding of the name (or the run of [function
statements](./functions.md#function-statements) it is in). Which binding that is
depends
only on where the name is written.

Any value can be bound, an object included:

```console
$ flan
> const n = [1, 2, 3].length
> n * n
9
> const make = fn () => intrinsics.iota()
> const first = make()
> const second = make()
> first == first
true
> first != second
true
> const shown = first.name ?? "(unnamed)"
> shown
"(unnamed)"
> x; const x = 1
(entry #10):1:1: Unbound variable: `x`.
> const x = 1
> { const x = x + 1; => x }
(entry #12):1:13: Cannot use `x` in its own declaration.
> const x = 2
(entry #13):1:7: Cannot declare `x` twice.
> [const y = 1]
(entry #14):1:2: Cannot use `const` except to begin a statement.

$ flan
> const n :: Int = 42
> n
42
> const s :: ?String = void
> s?
false
> const t :: ?String = "hi"
> t
"hi"
> const m :: Int = "no"
(entry #7):1:12-14: The value must be accepted by `Int`; got a value of class `String`.
> const G :: G = 1
(entry #8):1:12: Cannot use `G` in its own declaration.
> let G = Int
> const x :: G = 1
(entry #10):1:12: Cannot use `G` as a guard: it is a `let` variable.

$ fvi --write-format=compact 'it; const items = it[@a]; const it = items.length; it' <<<'{ a: [1, 2] }'
{a:[1,2]}
2
```

## `let` declarations and assignments

A **`let` declaration** declares a **variable**: a name bound to a value
which an **assignment** may later change. Both are statements, not
expressions.

<pre>
let <i>name</i> = <i>expression</i>
let <i>name</i> :: <i>Guard</i> = <i>expression</i>
let ?<i>name</i> = <i>expression</i>
let <i>name</i> :: ?<i>Guard</i> = <i>expression</i>
let ?<i>name</i>
let <i>name</i> :: ?<i>Guard</i>
<i>name</i> = <i>expression</i>
<i>name</i> = ?<i>operand</i>
<i>name</i> <i>op</i>= <i>expression</i>
</pre>

* **A `let` declaration** has the form of a [`const`
  declaration](#const-declarations), and the same rules for its name, its
  expression, its scope, and declaring a name once per sequence or block. It
  binds the name to a variable, which holds the expression's value.
* **Guard.** A `let` declaration (`let x :: G = e`, `let x :: ?G = e`, or `let x
  :: ?G`, including `unused`) may carry a [guard](./guards.md) after its name,
  as a `const` does. When the declaration runs, the guard is evaluated once,
  just before the initializer is evaluated (even for `let x :: ?G` with no
  initializer): an unbound name or a guard that produces `void` fails right
  there, at the guard, whereas a guard that evaluates to a non-guard value (such
  as `const five = 5; let x :: ?five`) is found only when a value is first
  checked. Then the initializer's value -- and every later assignment to the
  variable, whether plain (`x = e`), compound (`x += e` and the rest, checking
  the new value), optional (`x = ?operand`), or from inside a closure -- is
  checked by calling <code><i>Guard</i>.assertAccepts(<i>value</i>)</code>. On
  an optional variable (`let x :: ?G`), `void` skips the check both at the
  declaration and at an optional assignment (`x = ?operand`). A failed check
  throws whatever `.assertAccepts()` throws (for a class, `NotAccepted`),
  located at the guard for the declaration and at the assignment for an
  assignment, leaving the variable's previous value unchanged. As for `const`,
  `:: void` is a syntax error.
* **An assignment** is the variable's name (an identifier, or
  <code>#ident("<i>name</i>")</code>), an `=`, and an expression, to the end of
  the statement. It evaluates the expression and gives the variable its value,
  and yields no result of its own: a context which writes each result, as
  `fvi` does, writes nothing for it. The expression must produce a value,
  as a declaration's must.
* **What may be assigned.** The name must be that of a variable which a
  `let` declares where the assignment is: by a statement before it in its
  sequence or block, or in one around it, a function's body included, as
  [lexical scoping](#const-declarations) finds the binding of any name. A
  name which is a `const`, an argument, or a function's name there, or
  which no `let` declares (a name the environment binds, such as `it`,
  included), is a syntax error, as is an assignment before the `let`
  which declares its name.
* **An assignment is a statement.** It has no value, and stands only where
  a statement does: an `=` inside an expression (`if (x = 1)`, `a = b = c`) is a
  syntax error. So is an `=` after any expression other than a variable's name
  by itself (`x.y = 1`, `(x) = 1`), since only a variable can be assigned.
* **`void`.** A variable declared <code>let ?<i>name</i></code>, or with a
  guard, <code>let <i>name</i> :: ?<i>guard</i></code>, may hold `void`:
  its declaration's expression may produce `void`, as an
  [optional declaration's](#const-declarations) may, and it may omit the
  `=` and the expression, holding `void` from the start. Giving it `void`
  later takes a `?` at the assignment too, <code><i>name</i> =
  ?<i>operand</i></code>, since accepting `void` is always
  [explicit](./evaluation.md#producing-void): the operand is
  one operand (in parentheses, if it is more), in a position which
  accepts `void`. A plain assignment of an expression which produces `void`
  is a runtime error even to such a variable, and an assignment with `?` to
  a variable declared without `?` is a syntax error. A reference to a
  variable which holds `void` produces `void`.
* **Compound assignments.** For each
  [arithmetic](./operators.md#arithmetic-operators)
  and [bitwise](./operators.md#bitwise-operators) operator, the compound
  assignment operator is that operator followed by `=`, as one token: `+=`,
  `-=`, `*=`, `/=`, `%=`, `**=`, `<<=`, `>>=`, `&=`, `^=`, and `|=`.
  <code><i>name</i> <i>op</i>= <i>expr</i></code> is <code><i>name</i> =
  <i>name</i> <i>op</i> (<i>expr</i>)</code>: it gives the variable the
  operator's result with the variable's value as the left operand and the
  expression's as the right, whole (so `x *= a + b` multiplies by the sum), and
  the variable is read once. It is an assignment in every other way: the same
  variables may be assigned, and it is a statement. It is the operator's call,
  with the operator's rules, `void` included: neither the variable's value nor
  the expression's may be `void`, and no `?` follows the operator. There are no
  others (no `??=`, `&&=`, or `||=`).
* **Closures.** A [function](./functions.md#functions) made where a variable is
  in scope
  refers to the variable itself, not to the value it held when the
  function was made: it sees every later assignment, its own included, and
  so does every other function which refers to the variable.
* **Each time round.** A `let` makes a new variable each time it is
  evaluated: a `let` in a [`while`](./blocks.md#while)'s body makes one for each
  time
  round, so a function made in one time round refers to that time round's
  variable.

```console
$ flan
> let n = 0
> let i = 1
> while (i <= 100) {
|   n = n + i
|   i = i + 1
| }
> n
5050
> n = 0
> i = 1
> while (i <= 100) {
|   n += i
|   i += 1
| }
> n
5050
> fn counter() :: Function {
|   let n = 0
|   return fn () :: Int { n = n + 1; return n }
| }
> const next = counter()
> next()
1
> next()
2
> const c = 1
> c = 2
(entry #14):1:1: Cannot assign to `const c`.

$ flan
> let ?found
> const xs = [3, 8, 5]
> let i = 0
> while (i < xs.length) {
|   if (xs[i] > 4) { found = xs[i]; break }
|   i = i + 1
| }
> found ?? @none
8

$ flan
> let n :: Int = 1
> n += 4
> n
5
> n = "no"
(entry #4):1:1-8: The value must be accepted by `Int`; got a value of class `String`.
> let s :: ?String
> s = "ok"
> s
"ok"
> s = ?void
> s?
false
```

## Unused bindings

Every name a program binds must be read somewhere in its scope. A name which is
never read is an error, found when the program is parsed (or its AST is read),
before anything is evaluated. An assignment does not count as a read, so a `let`
which is only ever assigned is unused too. The names which count:

* `const` and `let` declarations, and function and class statements;
* a function's arguments, and a `catch`'s name;
* imports (a [namespace import](./imports.md#namespace-imports)
  is read through any reference to it, `ns.name`);
* a class's private members: its instance and static variables, its member
  classes, and its helper functions (a static one is read through
  `class.<name>` or `C.<name>` too).

A method is not a binding, and this rule does not cover it: a call finds the
method by its name, at run time. A function or a class is not read by its own
code, however its name is written there, so one which only refers to itself is
unused, a helper function or a member class included. A
[module](./imports.md#modules)'s exported definitions, and a program's top-level
function `main`, which its [vat](./vats.md) calls, always count as read, as do
the names which a top-level program's run binds (`it`) and the prelude's.

A binding which is unused on purpose is marked so, with the word `unused`
before its definition: an argument which a caller's shape requires, say.
The mark keeps the name, which documentation shows, and has no effect on
evaluation; a binding marked `unused` which is read is an error, so that
the mark stays true.

An argument declaration may instead be the
[placeholder](./functions.md#placeholder-arguments) `-`, which binds
nothing, and so is neither read nor marked. By the [style
guide](./style.md), a function expression's argument which is not read is
`-` (the index which `map` passes with each element, say), and a function
statement's, a method's, or a constructor's is marked `unused`, keeping the
name which documents it.

```scala
unused const DEBUG = false
unused fn helper() => 1
fn onClick(unused event) { clicks += 1 }
[1, 2].map(fn (-, v) => v * 2)
try { risky() } catch (unused e) { => @failed }

class Point {
  const x
  unused const created
  constructor(x) { created = now() }
  public getX() => x
}
```

`unused` comes first, before a declaration, a function or class
statement, an argument of any form (`unused ?x`, `unused ...xs`, `unused
k: v`, `unused :k`, `unused ...: kws`), a catch name, or a class's
variable, helper function, or member class (`unused static let n`). An
import has no such mark: one which is not used is removed. A constructor's
argument named like an instance variable is read by the binding it makes
of the variable (see [classes](./classes.md)), so it has no such mark either;
the variable may have one. `unused` is a
[reserved word](./grammar.md#reserved-words).

## Errors

The syntax errors of declarations and assignments, each with where it is
located. See [syntax errors](./errors.md#syntax-errors) for how syntax errors
are reported.

* ``Cannot assign to `const <name>`.``, ``Cannot assign to argument
  `<name>`.``, ``Cannot assign to catch name `<name>`.``, ``Cannot assign to
  function `<name>`.``, ``Cannot assign to class `<name>`.``, ``Cannot assign to
  import `<name>`.``, and ``Cannot assign to undeclared variable `<name>`.`` --
  An [assignment](#let-declarations-and-assignments) to a name which is not a
  `let`'s variable where the assignment is: a `const`, an argument, a catch
  name, a function's name, a class's name, an [import](./imports.md#imports)'s
  name, or a name which no `let` visible there declares (one never declared, one
  a later `let` declares, and one the environment binds, such as `stdout`). An
  assignment of a class's own variable before its declaration is [an error of the
  class's](./classes.md#the-order-of-members). Located at the name.
* `Cannot assign to an expression; only to a variable.` -- An `=`, or a
  compound assignment operator such as `+=`, after an expression statement's
  whole expression, when that expression is anything other than a variable's
  name by itself (`x.y = 1`, `(x) += 1`, `1 = 1`, `a + b = 1`). Located at the
  operator.
* ``Cannot assign with `?` to `<name>`: it is declared without `?`, so it
  may not hold `void`.`` -- An optional assignment, <code><i>name</i> =
  ?<i>operand</i></code>, to a variable declared <code>let <i>name</i></code>
  rather than <code>let ?<i>name</i></code> (or <code>let <i>name</i> ::
  <i>guard</i></code> rather than <code>let <i>name</i> ::
  ?<i>guard</i></code>). Located at the `?`.
* ``Cannot declare `<name>` twice.`` -- A [`const`
  declaration](#const-declarations), a [`let`
  declaration](#let-declarations-and-assignments), a [function
  statement](./functions.md#function-statements), or an
  [import](./imports.md#imports)'s name (a namespace import's included), of a
  name which an earlier statement of the same list or block declares (by any of
  them, the imports of a command-line program's
  [prelude](./imports.md#the-command-line-prelude) included), in
  a run of function statements or not, or which the same import binds already.
  Located at the second declaration's name.
* ``Cannot declare `<word>`: it is a reserved word.`` -- A declaration
  (of a variable, an argument, a function, or a class) whose name is a
  [reserved word](./grammar.md#reserved-words). Located at the word.
* ``Cannot declare `<name>` without a value: only `let ?<name>` may omit it.``,
  and ``Cannot declare `<name>` without a value: only `let <name> :: ?<guard>`
  may omit it.`` -- A `let` declaration with no `=` and expression, and with no
  `?`, the second where it has a guard. Located at the name.
* ``Cannot use `<name>` in its own declaration.`` -- A use of the name a
  `const` or `let` declaration declares in the declaration's own guard or
  expression (see [`const` declarations](#const-declarations)): a variable, or
  an assignment. Located at the variable, or at the assignment's name.
* ``Cannot use `?` before the name in a declaration which has a guard: write it
  before the guard, right after the `::`.`` -- A `?` before the name of a
  `const` or `let` declaration, a class's variable included, with a
  [guard](./guards.md#guards-which-allow-void), whether or not there is one in
  the guard (`const ?x :: Int = 1`, `let ?x :: ?Int`). Located at the `?` before
  the name.
* ``Cannot use `void` after `?` in a declaration guard: write `?` before the
  declared name, and no guard, for one which may be any value or `void`.`` --
  `:: ?void` on a `const` or `let` declaration, a class's variable included
  (`let x :: ?void`). Located at `void`.
* ``Cannot use `void` as a declaration guard.`` -- `:: void` on a `const` or
  `let` declaration, a class's variable included (`const x :: void = 1`).
  Located at `void`.
* ``Cannot use `<op>` in an expression.`` -- An `=`, or a compound
  assignment operator such as `+=` (_op_), inside an expression: an
  [assignment](#let-declarations-and-assignments) is a
  statement,
  not an expression (`if (x = 1)`, `f(x += 1)`, `a = b = c`,
  `const c = x = 1`, `return x = 1`, `fn () => x = 1`). Located at the
  operator.
* ``Unused variable `<name>`: use it, or mark it `unused`.`` -- A binding
  which nothing reads, and which is not marked `unused` (see [unused
  bindings](#unused-bindings)); in place of `variable` (a `const`, a `let`,
  or a catch name), the message names the kind of binding: `argument`,
  `function`, `class`, `instance variable`, `static variable`, `member
  class`, `static member class`, `helper function`, or `static helper
  function`. Located at the definition: an argument's, or a catch name's,
  at its whole form (`?x`, `k: v`, `...: kws`), and a class's variable's at
  its declaration.
* ``Unused import `<name>`: use it, or remove it.`` -- An import which
  nothing reads. Located at the name.
* ``Cannot mark `<name>` unused: it is used.`` -- A binding marked
  `unused` which something reads, a constructor's argument named like an
  instance variable included. Located as for an unused one.
* ``Cannot mark anything unused but a definition: a `const`, `let`,
  function, or class statement, an argument, a catch name, or a class's
  variable, helper function, or member class.`` -- The word `unused` before
  anything else: an expression, or a class's method or constructor.
  Located at the `unused`.
* ``Cannot use `const` except to begin a statement.`` -- The word `const`
  anywhere an expression is read: inside an expression, where a declaration
  cannot be; as a variable, which it cannot name; and where one expression
  alone is wanted, as from the library's `FlanParser.parseExpression()`.
  Likewise ``Cannot use `let` except to begin a statement.`` for the word
  `let`. Located at the word.
