Declarations and assignments
============================

## `const` declarations

A **`const` declaration** is a statement, not an expression: the word
`const`, a name, an `=`, and an expression.

<pre>
const <i>name</i> = <i>expression</i>
const <i>name</i> :: <i>Type</i> = <i>expression</i>
const ?<i>name</i> = <i>expression</i>
const ?<i>name</i> :: <i>Type</i> = <i>expression</i>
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
  is bound: a reference to it then produces
  `void`, which is the usual error where a value is required, and takes
  `??` (`x ?? 0`), the [presence test](./operators.md#the--operator) (`x?`), or
  an
  [optional argument](./expressions.md#expressions) (`f(?x)`). The `?` before
  the name marks
  it as one which may be `void`, as it does an argument's. Where the
  expression produces a value, the declaration is like any other.
* **Scope.** The name is in scope in the statements after the declaration,
  through the end of the sequence, and nowhere else. It is not in scope in the
  statements before it: a variable of that name there refers to whatever
  binding is in scope there, and with none it is an unbound variable.
* **Type annotation.** A `const` declaration (including `const ?x`, `unused
  const`, and `export const` in a module) may carry a
  [type annotation](#type-annotations) after its name:
  <code>:: <i>name</i></code>, naming a
  [type predicate](../runtime/class.md#methods) (any class, or any value with
  an `.assertAccepts()` method). When the declaration runs, the type is
  evaluated first, just before the initializer: an unbound name or a type
  that produces `void` fails right there at the type annotation (even on
  `const ?x :: T = void` and before the initializer runs). After the
  initializer is evaluated and before the name is bound, its value is checked
  by calling <code><i>Type</i>.assertAccepts(<i>value</i>)</code>. On an
  optional declaration (`const ?x :: T = e`), a `void` initializer skips the
  check, as an omitted [optional argument](./functions.md#argument-types)
  does, so a type whose value is not a predicate (such as `const bad = 42;
  const ?x :: bad = void`) is found only when a value is checked. A failed
  check throws whatever `.assertAccepts()` throws (for a class, `NotAccepted`),
  located at the type annotation; a declaration marked `unused` is still
  checked. The type's name resolves in the same scope as the expression, so
  the declared name itself is not available there (`const T :: T = ...` is the
  same own-declaration error as using `T` in its initializer). Writing
  `:: void` on a declaration is a syntax error (a declaration binds a value).
  `const` class member variables (instance and static) also take a type
  annotation, checked wherever the member is assigned (see
  [instance variables](./classes.md#instance-variables) and
  [static variables](./classes.md#static-variables)).
* **Not in its own expression or type.** The declaration's own type annotation
  and expression may not use the name it declares, by a variable or by an
  [assignment](#let-declarations-and-assignments), anywhere in it, a
  function or class made in it included: that is a syntax error, whether or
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

A value of any type can be bound, an object included:

```console
$ fvi --no-read --write-format=compact 'const n = [1, 2, 3].length
[n, n]
const make = fn () => intrinsics.iota()
const first = make()
const second = make()
[first.sequence, second.sequence]
const shown = first.name ?? "(unnamed)"
shown'
[3,3]
[11,12]
"(unnamed)"

$ fvi --write-format=compact 'it; const items = it[@a]; const it = items.length; it' <<<'{ a: [1, 2] }'
{a:[1,2]}
2

$ flan --eval 'x; unused const x = 1'
program:1:1: Unbound variable: `x`.

$ flan --eval 'const x = 1; => { const x = x + 1; => x }'
program:1:29: Cannot use `x` in its own declaration.

$ flan --eval 'const x = 1; const x = 2'
program:1:20: Cannot declare `x` twice.

$ flan --eval '[const x = 1]'
program:1:2: Cannot use `const` except to begin a statement.

$ fvi --no-read --write-format=compact 'const n :: Int = 42
const ?s :: String = void
const ?t :: String = "hi"
[n, s?, t]'
[42,false,"hi"]

$ fvi --no-read --write-format=compact 'const n :: Int = "no"
n'
program:1:12-14: The value must be accepted by `Int`; got a value of class `String`.

$ flan --eval 'const T :: T = 1; => T'
program:1:12: Cannot use `T` in its own declaration.

$ flan --eval 'let T = Int; const x :: T = 1; => x'
program:1:25: Cannot use `T` as a type: it is a `let` variable.
```

### Type annotations

Every name written in a type annotation (`:: Name` -- on a `const` or `let`
declaration, a `const` [class member](./classes.md#instance-variables), a
function or method [argument](./functions.md#argument-types),
or a function or method [result](./functions.md#result-types)) must refer to
an **immutable binding**:

* a `const` (in a block, at the top level, or in a module);
* an import's name;
* a function statement's or class statement's name;
* an argument or a `catch` name;
* a name the environment binds (`Int`, `String`, ...);
* inside a class, a `const` instance or static variable, a helper function, or
  a member class.

It may not refer to a mutable [`let`](#let-declarations-and-assignments)
variable of any kind (in a block, at the top level, or as a class's instance
or static variable): that is a preparation-time error, ``Cannot use `<name>`
as a type: it is a `let` variable.`` ([`MutableType`](./errors.md#mutabletype)),
reported before any of the program runs. Because a type's binding can never
change, when a type annotation is evaluated never changes its value.

Type annotations are evaluated in the program's **text order**, and each check
is made when the value exists:

* On a `const` or `let` declaration, the type is evaluated once just before the
  initializer and checked against the initializer's value (and, for `let`,
  against every later assignment).
* On a `const` or `let` [class member](./classes.md#instance-variables)
  (instance or static), the type is evaluated where the declaration stands in
  the initialization phase (before the member's initializer, if it has one),
  and checked when each value exists -- right away for an initializer or a
  constructor argument named like the member, at the assignment in the
  constructor body or static block, and (for `let` members) on every later
  assignment by the class's code.
* On a standalone function expression's
  [arguments](./functions.md#argument-types) and
  [result](./functions.md#result-types), the types are evaluated once when the
  function is constructed (argument types in declaration order, then the result
  type) and kept with the function; each call checks against those stored
  predicates. On a standalone class expression, its outer argument and result
  types (on its constructor, methods, and helper functions) are evaluated when
  the class is made, before its static initialization runs.
* In a [run](./functions.md#function-statements) of adjacent function and class
  statements, all outer and run-scoped argument and result types (on functions
  and on classes' constructors, methods, and helper functions) are resolved
  once the run is settled (in run text order, before any class's static
  initialization runs). On any class's static methods and static helper
  functions, types naming that class's own `static const` variables or static
  member classes are evaluated once per class part at the end of the static
  declaration phase, just before the static block.

## `let` declarations and assignments

A **`let` declaration** declares a **variable**: a name bound to a value
which an **assignment** may later change. Both are statements, not
expressions.

<pre>
let <i>name</i> = <i>expression</i>
let <i>name</i> :: <i>Type</i> = <i>expression</i>
let ?<i>name</i> = <i>expression</i>
let ?<i>name</i> :: <i>Type</i> = <i>expression</i>
let ?<i>name</i>
let ?<i>name</i> :: <i>Type</i>
<i>name</i> = <i>expression</i>
<i>name</i> = ?<i>operand</i>
<i>name</i> <i>op</i>= <i>expression</i>
</pre>

* **A `let` declaration** is a [`const` declaration](#const-declarations)
  but for the word, with the same rules for its name, its expression, its
  scope, and declaring a name once per sequence or block. What it binds the
  name to is a variable holding the expression's value.
* **Type annotation.** A `let` declaration (`let x :: T = e`,
  `let ?x :: T = e`, or `let ?x :: T`, including `unused`) may carry a
  [type annotation](#type-annotations) after its name:
  <code>:: <i>name</i></code>, naming an immutable binding whose value is a
  [type predicate](../runtime/class.md#methods). When the declaration runs,
  the type is evaluated once, just before the initializer is evaluated (even
  for `let ?x :: T` with no initializer): an unbound name or a type that
  produces `void` fails right there, at the type annotation, whereas a type
  that evaluates to a non-predicate value (such as `const five = 5;
  let ?x :: five`) is found only when a value is first checked. Then the
  initializer's value -- and every later assignment to the variable, whether
  plain (`x = e`), compound (`x += e` and the rest, checking the new value),
  optional (`x = ?operand`), or from inside a closure -- is checked by calling
  <code><i>Type</i>.assertAccepts(<i>value</i>)</code>. On an optional
  variable (`let ?x :: T`), `void` skips the check both at the declaration
  and at an optional assignment (`x = ?operand`). A failed check throws
  whatever `.assertAccepts()` throws (for a class, `NotAccepted`), located
  at the type annotation for the declaration and at the assignment for an
  assignment, leaving the variable's previous value unchanged. As for
  `const`, `:: void` is a syntax error.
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
  a statement does: an `=` inside an expression (`if (x = 1)`, `a = b = c`)
  is a syntax error, as is one after a statement's expression which is no
  variable's name alone (`x.y = 1`, `(x) = 1`), since only a variable is
  assigned.
* **`void`.** A variable declared <code>let ?<i>name</i></code> may hold `void`:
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
  and [bitwise](./operators.md#bitwise-operators) operator, a compound
  assignment
  operator is it followed by `=`, as one token: `+=`, `-=`, `*=`, `/=`,
  `%=`, `**=`, `<<=`, `>>=`, `&=`, `^=`, and `|=`. <code><i>name</i> <i>op</i>=
  <i>expr</i></code> is <code><i>name</i> = <i>name</i> <i>op</i>
  (<i>expr</i>)</code>: it gives the variable the operator's result with the
  variable's value as the left operand and the expression's as the right, whole
  (so `x *= a + b` multiplies by the sum), and the variable is read once. It is
  an assignment in every other way: the same variables may be assigned, and it
  is a statement. It is the operator's call, with the operator's rules, `void`
  included: neither the variable's value nor the expression's may be `void`, and
  no `?` follows the operator. There are no others (no `??=`, `&&=`, or `||=`).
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
program:1:14: Cannot bind `const c`.

$ flan --eval 'let n :: Int = 1
n += 4
=> n'
5

$ flan --eval 'let ?s :: String
s = "ok"
const a = s
s = ?void
=> [a, s?]'
[
  "ok",
  false
]

$ flan --eval 'let n :: Int = 1; n = "no"; => n'
program:1:19-26: The value must be accepted by `Int`; got a value of class `String`.
```

## Unused bindings

Every name a program binds is read somewhere in its scope: one it never
reads is an error, found when the program is parsed (or its AST is read),
before anything is evaluated. An assignment is no read, so a `let` which is
only ever assigned is unused too. The names which count:

* `const` and `let` declarations, and function and class statements;
* a function's arguments, and a `catch`'s name;
* imports (a [namespace import](../runtime/imports.md#namespace-imports) is
  read through any reference to it, `ns.name`);
* a class's private members: its instance and static variables, its member
  classes, and its helper functions (a static one is read through
  `class.<name>` or `C.<name>` too).

A method is no binding: a message reaches it, by name, as the program runs.
Neither is a function's or a class's own name inside its own code, so a
function which only calls itself is unused. A
[module](../runtime/imports.md#modules)'s exported definitions, and a
program's top-level function `main`, which its [vat](../runtime/vats.md)
calls, are read by definition, as are the names a top-level program's run
binds (`it`) and the prelude's.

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

* ``Cannot bind `const <name>`.``, ``Cannot bind argument `<name>`.``,
  ``Cannot bind catch name `<name>`.``, ``Cannot bind function `<name>`.``,
  ``Cannot bind import `<name>`.``, and ``Cannot assign to undeclared
  variable `<name>`.`` -- An
  [assignment](#let-declarations-and-assignments) to a name which is no
  `let`'s variable where the assignment is: a `const`, an argument, a catch
  name, a function's name, an [import](./imports.md#imports)'s name, or a
  name which no `let` visible there declares (one never declared, one a later
  `let` declares, and one the environment binds, such as `stdout`). Located
  at the name.
* `Cannot assign to an expression; only to a variable.` -- An `=`, or a
  compound assignment operator such as `+=`, after an expression
  statement's whole expression when that expression is no variable's name
  alone (`x.y = 1`, `(x) += 1`, `1 = 1`, `a + b = 1`): only a variable is
  assigned. Located at the operator.
* ``Cannot assign with `?` to `<name>`: it is declared without `?`, so it
  may not hold `void`.`` -- An optional assignment, <code><i>name</i> =
  ?<i>operand</i></code>, to a variable declared <code>let <i>name</i></code>
  rather than <code>let ?<i>name</i></code>. Located at the `?`.
* ``Cannot declare `<name>` twice.`` -- A
  [`const` declaration](#const-declarations), a
  [`let` declaration](#let-declarations-and-assignments), a
  [function statement](./functions.md#function-statements), or an
  [import](./imports.md#imports)'s name (a namespace import's included), of a
  name which an earlier statement of the same list or block declares (by
  any of them, the imports of a command-line program's
  [prelude](../runtime/imports.md#the-command-line-prelude) included), in a
  run of function statements or not, or which the same import binds
  already. Located at the second declaration's name.
* ``Cannot declare `<word>`: it is a reserved word.`` -- A declaration
  (of a variable, an argument, a function, or a class) whose name is a
  [reserved word](./grammar.md#reserved-words). Located at the word.
* ``Cannot declare `<name>` without a value: only `let ?<name>` may omit
  it.`` -- A `let` declaration with no `=` and expression, of a name not
  marked with `?`. Located at the name.
* ``Cannot use `<name>` in its own declaration.`` -- A use of the name a
  `const` or `let` declaration declares in the declaration's own type
  annotation or expression (see [`const` declarations](#const-declarations)):
  a variable, or an assignment. Located at the variable, or at the
  assignment's name.
* ``Cannot use `void` as a declaration type.`` -- `:: void` on a `const` or
  `let` declaration (`const x :: void = 1`, `let ?x :: void`). Located at
  `void`.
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
  nothing reads. Located at the import.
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
