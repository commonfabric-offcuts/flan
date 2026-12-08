Declarations and assignments
============================

## `const` declarations

A **`const` declaration** is a statement, not an expression: the word
`const`, a name, an `=`, and an expression.

```
const <name> = <expression>
const ?<name> = <expression>
```

It evaluates the expression and binds the name to its value, and it yields no
result of its own. It stands only where a statement does, in a statement
sequence or a block: `const` inside an expression (in parentheses, in an array,
among
arguments, and so on) is a syntax error, and so is a declaration given where
one expression is wanted.

* **The name** is an identifier (not a string), and not a reserved word:
  `void`, the keyword values (`true`, `false`, `null`, `undefined`,
  `infinity`, `nan`), and the words of Flan's statements and keyword forms
  (`const`, `let`, `if`, `else`, `block`, `breaker`, `while`, `break`,
  `continue`, `fn`, `return`, `try`, `catch`, `finally`, `throw`, `new`),
  the words of [classes](./classes.md) (`class`, `final`, `public`,
  `this`), and the operator words `as` and `instanceof`, name no
  variable. Or it is written
  [`#ident("<name>")`](./expressions.md#expressions), which declares any name at
  all, those
  included: `const #ident("a b") = 1` and `const #ident("void") = 2`, each
  then referred to by the same form.
* **The expression** is any expression, to the end of the statement: in
  `const x = a ?? b`, the name is bound to what the whole `void` wrangler
  produces. It must produce a value: one which
  [produces `void`](./evaluation.md#producing-void) is a runtime error, unless
  the
  declaration is optional (below).
* **An optional declaration**, `const ?<name> = <expression>`, binds the name
  to `void` where the expression produces `void`, as an omitted
  [optional parameter](./functions.md#functions) is bound: a reference to it
  then produces
  `void`, which is the usual error where a value is required, and takes
  `??` (`x ?? 0`), the [presence test](./operators.md#the--operator) (`x?`), or
  an
  [optional argument](./expressions.md#expressions) (`f(?x)`). The `?` before
  the name marks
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
  statement](./functions.md#function-statements), is a syntax error.
* **Shadowing.** A declaration may give a name which the environment already
  binds, such as `it` or `iota`. From the next statement on, the name refers
  to the declaration's value; the declaration's own expression still sees the
  environment's binding, so `const it = it[@a]` narrows `it` for the rest
  of the sequence.

Flan's scoping is **lexical**: a variable refers to the binding which is in
scope at the place in the text where the variable is written, which is the
nearest declaration of its name before the statement it is in, or else the
environment's binding of the name (or the run of [function
statements](./functions.md#function-statements) it is in). Which binding that is
depends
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

## `let` declarations and assignments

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
  accepting `void` is always [explicit](./evaluation.md#producing-void): the
  operand is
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
  `%=`, `**=`, `<<=`, `>>=`, `&=`, `^=`, and `|=`. `<name> <op>= <expr>` is
  `<name> = <name> <op> (<expr>)`: it gives the variable the operator's
  result with the variable's value as the left operand and the
  expression's as the right, whole (so `x *= a + b` multiplies by the sum),
  and the variable is read once. It is an assignment in every other way:
  the same variables may be assigned, and it is a statement. It is the
  operator's call, with the operator's rules, `void` included: neither the
  variable's value nor the expression's may be `void`, and no `?` follows
  the operator. There are no others (no `??=`, `&&=`, or `||=`).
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
