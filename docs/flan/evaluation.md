Evaluation
==========

* An expression is evaluated in an environment. A variable evaluates to the
  value the environment binds to its name, and it is a runtime error if the
  environment binds no such name; a literal, to the literal itself (parsed
  once, when the expression is); a computed value, to the value it builds
  (below); and a parenthesized expression, to that expression's result, in
  the same environment.
* A computed value is built anew each time it is evaluated. Its expressions (at
  value positions, in parts, and in spread entries) are evaluated in the
  environment the computed value is, left to right as written, each once, and
  the value is the literal's with each expression's result in its place, and the
  elements or properties of each spread entry's result in that entry's place.
  Each position takes values of its own kind, which the page of the type it
  belongs to gives under "Flan syntax": an
  [array](../../src/flan-system/skeletons/core/base/Array.flan#flan-syntax)'s
  elements, hole counts, and spread entries, a
  [record](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)'s
  keys and values (including what a repeated key, a `delete` entry, and a spread
  entry mean), a
  [pickle](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax)'s
  tag and payload, a
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax)'s
  unit and value, a
  [hash](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax)'s tag
  and, in the form `#hash[...]`, its payload, and what is in the parentheses of
  a [`char`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax).
* An expression followed by a getter call, a method call, a bracket form, or a
  call evaluates the expression first, and the form applies to its result,
  the receiver. So a chain is applied left to right: `it[1][@x][2]` gets
  element 1 of `it`, then property `"x"` of that, then element 2 of that.
* A [`void` wrangler](./operators.md#the-void-wrangler) evaluates its operands
  left to
  right, in the environment it is evaluated in, up to the first which
  produces a value, which is its result; the operands after that one are not
  evaluated. If none produces a value, neither does the `void` wrangler.
* A [guard check](./guards.md#guard-checks) evaluates its expression, then its
  guard, and then calls the guard's `.assertAccepts()` with the value. Its
  result is the expression's.
* The result of each of the four forms is itself an ordinary value: `.length`
  yields an `int`, `.class` yields a class, `[index]` on a `blob` yields an
  `int`, and so on. So any result can be the receiver of another:
  `it.tag.string` on a pickle yields a `string`, and `it.blob.length`
  on a hash yields the payload length in bytes. (A method may instead produce
  [`void`](#producing-void).)
* Which methods a value has depends on its
  [class](../../src/flan-system/skeletons/core/base/Class.flan). For example,
  `.length` applies to every array, string, and `blob`, and to nothing else, and
  `.displayWidth` applies only to strings; `()` applies to the objects which
  have the method `op ()`, such as functions.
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
  such as a method the receiver's class does not have, a receiver which takes
  no bracket form or cannot be called, or the wrong number of arguments. If
  there is an argument spread or an optional argument among them, we make one
  array of all the arguments, as the [array
  literal](../../src/flan-system/skeletons/core/base/Array.flan#flan-syntax) of
  the same items would be made. (An optional argument is the spread of an array
  of its value, or of an empty array.) Once the whole array is evaluated, we
  check that it has no holes (see [Flan AST
  types](./ast/CallAst.md#calls-whose-message-is-made-at-run-time)). Keyword
  arguments are evaluated after all the positional ones, left to right as
  written, and together make a record, as the record literal of the same entries
  would (an optional keyword argument being an optional entry, and a keyword
  spread a spread), whose entries are the keyword arguments the method gets.
* A method call applies the method to the receiver with its arguments and yields
  a value, and so does each of the other forms, being a method call. The
  [reference](../../src/flan-system/skeletons/core/base.flan) specifies the
  methods of each built-in class, and what each accepts. The ones every value
  has, such as `.class` and `.hash()`, are the [universal
  methods](../../src/flan-system/skeletons/core/base/Any.flan). A method may
  take optional arguments after its required ones, as a breaker's `break` does,
  and keyword arguments, as a stream's `printStr` does; its entry says so.
* In a top-level program, the statements are evaluated in order, each once,
  as in a block. An expression is evaluated in the program's environment as
  it then stands, and emits its own result, or nothing if it produces
  `void`. A [`const` declaration](./declarations.md#const-declarations)
  evaluates its expression in that environment. The statements after it are
  evaluated in the same environment, but with the declaration's name bound to
  the value, in place of any binding which the name had. A declaration emits
  nothing.

## Producing `void`

`void` is the absence of a value, and is never stored: no variable, array,
record, or other value holds it. An array's hole and a record entry which
removes a key have forms of their own,
[`hole`](../../src/flan-system/skeletons/core/base/Array.flan#fval1-syntax)
and
[`delete`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax),
and neither is `void`. Since it is never stored, a `void` cannot later be
mistaken for a value, unlike JavaScript's `undefined`, which both means "no
value here" and is a value which can be stored (see [differences from
JavaScript](./differences-from-javascript.md#void-is-not-a-value)).

A method, and so a call of a function, may **produce `void`**, that is, no value
at all: it is applied for what it does, as a
[stream](../../src/flan-system/skeletons/core/base/OutputStream.flan)'s
`printStr` is applied for what it prints. An expression whose last getter call,
method call, bracket form, or call produces `void` produces `void` itself, and
so does that expression in parentheses. A getter may produce `void` too, where
what it gets is not there, as the `.name` of an
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) which has no name
does, and so may a method which looks something up, where what it looks for is
not there: a bracket form for a key or index that does not exist, and a
`.locate()` (or one of its kin) for an element it does not find. The expression
`void` produces `void` and does nothing else, as does a
[block](./blocks.md#blocks) without a result. A reference to a
[function](./functions.md#functions)'s optional argument which the call did not
give produces `void` too.

* At the top level, an expression which produces `void` yields no result:
  a context which writes each result, as `fvi` does, writes nothing for it.
* Anywhere a value is required, an expression which produces `void` is a runtime
  error: as the receiver of a getter call, a method call, a bracket form, a
  slice form, or a call; as an argument, a keyword argument, a bracket key, or a
  slice bound (where the form which the error names is the one whose method is
  called, however the call is written: see [`VoidUsed`](./errors.md#voidused),
  which lists each of these places in the words of its message); as the target
  or the message of an applied message, or an argument of a message written out;
  as an array element, a hole count, a record key or value, or a pickle's tag or
  payload, either part of a `quant` or a `#hash[...]`, or what a `char` is made
  of; as the operand of a spread entry, and the arguments of a call with an
  argument spread; as a guard, what a [guard check](./guards.md#guard-checks)
  checks, a test, a `throw`'s problem, or a class's superclass; and as the value
  of a `const`, a `let`, an assignment (of an instance or a static variable
  among them), or an escape, or an unmarked result. A `void` does not make a
  hole or remove an entry: those are written `hole` and `delete` (so `[hole]`
  has a hole and `[void]` is an error, and `{ a: delete }` has no `a` and
  `{ a: void }` is an error).
* The word `void` itself, in parentheses or not, is a syntax error in any of
  those places, since it would always be an error at run time there: `f(void)`,
  `void + 1`, `const x = void`, `=> void`, `return void`. To give no value on
  purpose, mark the place with a `?`, as below, or leave the value out:
  `=> ?void`, `return`. Only the word itself is checked before the program runs.
  So `f(c ? 1 : void)` is a runtime error, if `c` is `false`. The value and the
  options of a [template](./templates.md)'s hole are not checked this way
  either: `` `${void}` `` is a runtime error.
* A [`void` wrangler](./operators.md#the-void-wrangler) gives an expression
  which may
  produce `void` an alternative: `a ?? b` is what `a` produces, or else
  what `b` does. So the program has a value either way.
* The [`?` operator](./operators.md#the--operator) tells whether an expression
  produces a
  value: `a?` is `true` or `false`.
* Since `void` is never stored, an absent value cannot go unnoticed and then
  cause an error somewhere else later. So a lookup can produce `void`, and not
  be an error by itself. Choosing to accept a possible `void` where a value is
  otherwise required is an explicit act, made where it is produced: a `?` before
  what may be `void` marks each place that takes one, an [optional
  argument](./functions.md#functions) declared by a function (`fn (?x)`,
  `fn (k: ?x)`, `fn (x :: ?Int)`) or [passed in a
  call](./expressions.md#expressions) (`f(?x)`, `f(k: ?x)`), an [optional
  declaration](./declarations.md#const-declarations) (`const ?x = ...`, `let ?x
  = ...`, `const x :: ?Int = ...`, and `let ?x` alone), an [optional
  assignment](./declarations.md#let-declarations-and-assignments) (`x = ?y`), an
  [optional element, entry, or indexed value](./expressions.md#expressions)
  (`[?x]`, `{ k: ?x }`, `[(i): ?x]`), a marked result (a block's or a program's
  `=> ?x`, a function's `=> ?x`), and a marked escape (`return ?x`, `break ?x`,
  `break k ?x`); `??` and the `?` operator accept a `void` with no mark, and so
  does a statement whose value is not used.

**Positions which accept `void`.** Whether a `void` which an expression produces
is accepted, or is an error, depends only on the expression's position in the
syntax. So `{ a: 1 }[@b] ?? 5` is `5`, while `const v = { a: 1 }[@b]` fails at
the bracket form, saying that it produced `void` where a value is required.

| Position | Accepts `void`? |
|---|---|
| the operand of the `?` operator (`x[k]?`), and each operand of `??` but the last (`x[k] ?? d`) | yes |
| an operand marked with `?`: an argument, a keyword argument, an array element, a record entry's value, an optional declaration's or assignment's expression, a result, and an escape's value (`f(?x[k])`, `[?x[k]]`, `const ?v = x[k]`, `v = ?x[k]`, `=> ?x[k]`, `fn () => ?x[k]`, `return ?x[k]`) | yes |
| the `=>` body of a function with an optional result guard (`fn () :: ?Int => x[k]`) | yes |
| the expression of a guard check whose guard has a `?` (`x[k] :: ?Int`) | yes |
| a statement whose value is not used, and a top-level statement | yes |
| anything else, where a value is required: the target of a call or a bracket form (`x[a][b] ?? d` fails for a missing `a`), an argument, element, or entry without `?`, an operand of any other operator, the expression of a guard check without `?` (`x[k] :: Int`), a test, a `const`'s or a `let`'s value, an assignment's value, and a result (`=> x[k]`, `fn () => x[k]`), `return`, or `break` without `?` | no |

An `if`'s or a conditional's branches, the last operand of `??`, a guard check
whose guard has a `?`, and parentheses pass a `void` through to the position of
the form around them. An unmarked result, of a block, a program, or a function,
must produce a value, and one which produces `void` is an error. One which may
produce `void` is marked with `=> ?`, or, for a function, has an [optional
result guard](./functions.md#optional-result-guards). Likewise, the value of a
`return` or a `break` which may produce `void` is marked with `?`. A function
with a block, and a program with no `=>`, produce what their blocks do.

Each such mark is only for the result, `return`, or `break` which has it. So a
`return` or a `break` with no value always ends its function, `block`, or
`while` with `void`, whether or not the results in the blocks which it exits are
marked. Only a function's [result guard](./functions.md#result-guards) is for
every way in which the function gives a result.

A top-level statement passes a `void` on to the context which runs the
program, which decides what it means there: `fvi` writes no result for
it.

```console
$ fvi --no-read --write-format=compact 'stdout.printStr("a\n"); 1; stdout.printStr("b\n")'
a
1
b

$ fvi --write-format=compact 'it[@name]' <<<'{ name: "x" } { id: 1 } { name: "z" }'
"x"
"z"

$ flan
> [1, stdout.printStr("")]
(entry #1):1:5-23: Cannot use an expression which produces `void` as a method argument.
> intrinsics.iota().name ?? "(unnamed)"
"(unnamed)"
> const r = { a: 1 }
> r[@b] ?? 5
5
> [1, hole, 3][1] ?? @hole
@hole
> const v = r[@b]
(entry #6):1:11-15: Cannot use an expression which produces `void` as the value of a `const`.
```

## Errors

Evaluation is strict: where a value is required and there is none, there is no
silent fallback to `undefined` or `null`. A program in which a value may be
absent tests for that (with `??` or `?`, where what it calls [produces
`void`](#producing-void)). The system reports a runtime error due to:

* A variable which the environment does not bind. (A context may well check
  for this before evaluating anything, as `fvi` does, reporting it as its own
  kind of error; the runtime error is what the library itself reports.)
* An attempt to access a key or index that doesn't exist on a value, with the
  bracket form `[key]`, except in a position which [accepts
  `void`](#producing-void), where it produces `void` instead. If the value is of
  a type which has no keys or indices, such as an `int`, it is an error in any
  position. Negative indices and array holes count as nonexistent. A key of the
  wrong class is an error too: a record's key is a `symbol`, or a `string`
  naming one, so `it[1]` on a record is an error, and an index is an `int`, so
  `it["1"]` on an array is an error.
* A method call whose method the value's class does not have, whose argument
  count is wrong, or whose arguments are not what the method accepts.
* A getter call whose getter the value's class does not have.
* A call of a value which does not have the method `op ()`, or of a function
  with the wrong number of arguments, or with arguments which are not what it
  accepts.
* An expression which [produces `void`](#producing-void), where a value is
  required.
* An alternative of a [`void` wrangler](./operators.md#the-void-wrangler) whose
  own
  evaluation fails, when it is evaluated. The error is located where it arises,
  as in any expression.
* A method call's or a call's argument, or a bracket form's key, whose own
  evaluation fails; and the arguments of a call with an argument spread,
  when they are not an `array` with no holes.
* An expression in an array or record literal whose result is not what its
  place takes, or whose own evaluation fails. Such a literal is method calls
  (see
  [desugaring](./desugaring.md#literals-with-expressions-in-them)), whose
  errors are those methods': a hole count, an index, or a computed record key is
  one of their arguments, and an error about it is [located at the
  call](./errors.md#runtime-errors). A hole count may be `0`, a run of no
  holes.

An error anywhere in an expression (in a variable, in any expression or
spread entry of a computed value, in any getter call, method call, bracket
form, or call, or in an operand of a `void` wrangler which is evaluated) is
an error for the whole expression; nothing after it is evaluated.
In a top-level program, evaluation stops at the failing statement: the results
which were emitted before it are kept, and no statement after it is evaluated.
An error in a declaration's expression is reported as any runtime error is, at
the part of the expression being evaluated when it arose (see [runtime
errors](./errors.md#runtime-errors)), with no prefix naming the declaration. The
exact text of every runtime error is specified in the
[errors](./errors.md#runtime-errors) page. A program can catch some of
them, and raise its own, with [`try` and
`throw`](./try-and-throw.md#errors-as-values-try-and-throw).
