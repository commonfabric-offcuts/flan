Expressions
===========

An expression is a variable, a literal, a [template](./templates.md#templates),
a parenthesized expression, or one of the [keyword
forms](./blocks.md#keyword-forms) (a block, an `if`, a named block, a
`while`, a function, and the escapes `break`, `continue`, and `return`); or
it is an expression followed by a getter call, a method call, a bracket
form, or a call, which applies to the value of the expression before it, its
**receiver**; or it is a [prefix operator](./operators.md#prefix-operators) and
the expression after it, its operand; or it is two or more of those with binary
operators between each and the next, as the
[operator clusters](./operators.md#operator-clusters) allow; or it is a
[conditional](./operators.md#the-conditional-operator), `c ? a : b`; or it is an
expression and the guard which checks its value, a [guard
check](./guards.md#guard-checks), `x :: Int`. The names in backticks below are
those of the [grammar](./grammar.md#grammar).

* A `variable` is an [identifier](./values.md#identifiers) (a
  letter or `_` followed by letters, digits, and `_`, such as `it`, `x_1`,
  or `_`), which names a binding in the environment the expression is
  evaluated in. Which names are bound is the program's and the evaluating
  context's business: a program [imports](./imports.md#imports) what it uses,
  and `fvi`
  binds `it` to the value that was read (not with `--no-read`), as its
  [manual](../tools/fvi.md#expressions) describes. The words of Flan's
  statements and keyword forms (`const`, `let`, `if`, and the rest; see
  [`const` declarations](./declarations.md#const-declarations)), and the
  words of [classes](./classes.md) (`class`, `final`, `public`, and `this`,
  which in a class's code is the object, and is a syntax error elsewhere),
  are never variables, and nor
  are the words the value syntax reserves (`true`, `false`, `null`,
  `undefined`, `infinity`, `nan`, `void`, `hole`, and `delete`): the first
  six are literals, and `void` is an expression which produces `void` (the
  empty [block](./blocks.md#blocks), as `{ void }` is), so where a value is
  required, it is the usual error for an expression which produces `void`.
  `hole` and `delete` are syntax of the literals only: an array
  [hole](../../src/flan-system/skeletons/core/base/Array.flan#fval1-syntax),
  and a record's [`delete`
  entry](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax),
  which removes a key; anywhere else either is a syntax error. A word which is
  not an identifier (`Tag@1`, `a@b`) is a syntax error.

  A variable is also written <code>#ident("<i>name</i>")</code>: the word
  `ident` directly after a `#`, then one string in parentheses, whose content is
  the name. <code>#ident("<i>name</i>")</code> writes an identifier of any name,
  and stands wherever a name is declared or referred to by itself (a
  [`name`](./grammar.md#productions)): as a variable, and as the name of a
  [declaration](./declarations.md#const-declarations), a function, a class,
  an argument, a `catch`, a `block` (and after `break` and `breaker`), and
  an import's binding. Where a method or a keyword is named (a
  `memberName`: after a `.`, a public method's name, and a keyword's), a
  string stands for a name of any text instead, as it does as a record key,
  and so does a quoted symbol, and a pickle's quoted tag; the form is not
  written there. This is the general
  way to write a variable, since a binding's name may be
  any string, and the identifier by itself is the common way, for a name
  which is an identifier and not a reserved word. The two mean the same:
  `#ident("it")` is `it`, and each is the reference to the binding of that
  name which is in scope where it is written, an environment's or a
  [declaration](./declarations.md#const-declarations)'s. `#ident("a b")`,
  `#ident("const")`, and `#ident("")` are references to variables which
  have no other spelling.

  One thing the form is for is a name from elsewhere which is a reserved word
  here, as in the use of an API whose own reserved words aren't Flan's. So a
  reserved word written plainly never refers to a variable of that name: in a class's
  code, `this` is the object (or, in its static code, the class),
  [`class`](./classes.md#class-side-references) the class, and
  [`super`](./classes.md#subclasses) its superclass, whatever the program
  declares, while `#ident("this")`, `#ident("class")`, and `#ident("super")` are
  variables like any other, unbound unless the program declares them.

  The string is a literal, in either of its
  [forms](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax),
  and nothing else: what is between the parentheses is not an expression, so the
  name is fixed by the text, as a quoted symbol's is, and is never computed.
  Whitespace and comments may stand before the `(` and on either side of the
  string, as they may within `#quant(...)`; none may stand between the `#` and
  the word. Anything but one string between the parentheses is a syntax error.
  `ident` is this form's word only when it is the whole of what follows the `#`:
  `#ident@1(...)` and `#ident.x@1(...)` are pickles, whose tags those are.

  ```console
  $ flan
  > const xs = [7, 8]
  > #ident("xs").length
  2
  > xs.length
  2
  > const #ident("two words") = 5
  > #ident("two words") + 1
  6
  > #ident("three little words")
  (entry #6):1:1-28: Unbound variable: `#ident("three little words")`.
  > #ident(it)
  (entry #7):1:8: Unexpected token `it`; expected a string.
  > fn labeled(class: #ident("class")) => `<b class=${#ident("class")}>`
  > labeled(class: "x")
  "<b class=x>"
  ```
* A `literal` is any value written in the value syntax, of any type, with
  comments and whitespace inside it as that syntax allows, but without the
  `fval1:` format prefix (writing one is a syntax error). The value syntax here
  is Flan's, which is FVAL1's with one extension: a pickle or hash tag, or a
  `quant` unit, may be outside its FVAL1 syntax, quoted or unquoted
  (`#"Odd Tag"(1)`, `#"widget"(1)`, `#com.example.Draft {}`), as the
  [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax)
  page describes. In FVAL1 input, such tags are a syntax error.
* The **value positions** of a compound literal are an array element, the
  count of a hole run, and a record value, and each holds an expression,
  written as it stands, which ends at the `,` or the closing bracket after it:
  `[it, it.length]`, `[hole * n]`, `{ a: it[@x], n: "abc".length }`.
  A word there is a variable, as anywhere else in an expression, and a literal
  there may be followed by a getter call or any of the other forms, which
  applies to it: `[[1, 2][0]]` is `[1]`. A literal count by itself, as in
  `hole * 3`, is a hole run's count as in FVAL1; a number literal with
  anything applied to it is not a count (`[hole * 3 .class]` is a syntax
  error).
* The **key positions** are a record key, a pickle's tag, a `quant`'s unit, and
  the tag of the form `#hash[...]`. A word there is the key or the tag itself,
  as in FVAL1 (`{ value: 1 }` has the key `@value`), so an expression there is
  written in parentheses, as a **part**: `{ (k): 1 }`, `#(t)(1)`, `#(t) [1]`,
  `#quant((u): 1)`, `#hash[(t): b]`.
* After the `:` of a
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax) or
  of the form
  [`#hash[...]`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax)
  is an expression, written as it stands, which ends at the `)` or the `]`:
  `#quant(epochDay: day + 1)`, `#hash[fid1: b[..!32]]`. So it is in the
  parentheses of a
  [`char`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax):
  `#char(n + 1)`.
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
  which a word can write, while a bracket form holds a key or index to look
  up, which may be any value, as any method's argument may. A
  literal there may be followed by a getter call or any of the other forms,
  which applies to it, and parentheses there are allowed, not needed:
  `it[(k)]` is `it[k]`.
* The payload of a pickle, `formPayload` in the [grammar](./grammar.md#grammar),
  in
  parentheses holds an expression: `#Tag@1(it.length)`, `#Tag@1(x)`. An
  array or record payload written directly is a compound literal with value
  positions of its own, `#Tag@1 [it]` or `#Unavailable@1 { reason: r }`.
  A computed value takes its payload as it comes, whatever the tag, under a
  [standard pickle tag](./standard-pickle-tags.md) as under
  any other.
* A **spread entry** is `...` and an expression, as an element of an array
  literal or an entry of a record literal, anywhere among them and any number of
  times: `[...it, 1, ...it]`, `{ a: 1, ...it[@b], c: 2 }`. The `...` is one
  token, three dots with nothing between them, and whitespace and comments may
  follow it. Its expression ends as an element's does. A spread entry stands
  only among an array's elements or a record's entries, a pickle's array or
  record payload written directly included (`#Tag@1 [...it]`), and among a
  method call's or a call's arguments: not as a record's key or value
  (`{ a: ...it }` is a syntax error), not in a hole count, not between the
  parentheses of a pickle's payload, not in a `blob`, `hash`, `quant`, or
  `char`, not as an expression of its own, and not in a bracket form, whose
  brackets hold one expression (`it[...k]` is a syntax error; the method call
  takes a spread, `it."op []"(...k)`).
* Among a method call's or a call's arguments, a spread entry is an
  **argument spread**, anywhere among them and any number of times:
  `it.f(...args)`, `it.f(1, ...a, 2, ...b)`. It spreads an array: its
  expression's result is an `array`, or a value converted to one by
  [`as`](./operators.md#spreads-and-as), whose elements are arguments in its
  place, in
  order. An argument is a value, and a hole is never made one, so an array
  with a hole is a runtime error there, as is a value which does not
  convert.
* Among a method call's or a call's arguments, `?` and one operand is an
  **optional argument**, anywhere among them and any number of times: the
  operand's value as an argument where it produces one, and no argument at
  all where it [produces `void`](./evaluation.md#producing-void), the arguments
  after it
  moving up: with `x` producing `void`, `f(?x, 1)` is `f(1)`, and `1` is the
  first argument. So a function passes on an optional argument it received or
  not: `fn g(a, ?b) => f(a, ?b)`. The `?` before the operand marks it as one
  which may produce `void`, as the `?` of a declared [optional
  argument](./functions.md#functions) marks one which may be omitted; `f(b)`
  with an omitted `b` is the error for a `void` argument. The operand is
  evaluated once, and it is a single operand, with what follows it (a variable,
  a literal, a getter call, a method call, a bracket form, a call, a prefix
  operator's form, or a parenthesized expression): a binary operator or a
  conditional there is a syntax error, and is written in parentheses (`f(?(a ??
  b))`). Whitespace may stand between the `?` and its operand. Since the
  arguments after an omitted one move up, an optional argument among a method's
  paired arguments re-pairs those after it: `r.with(@a, ?x, @b, 1)` with `x`
  producing `void` is `r.with(@a, @b, 1)`, whose pairs are `@a, @b` and then `1`
  alone.
* Among a method call's or a call's arguments, after all the positional
  ones, a keyword, `:`, and an expression is a **keyword argument**, and a
  keyword, `:`, `?`, and one operand an optional keyword argument, left out
  where the operand produces `void` (with the same rules for the operand as
  an optional argument's); <code>:<i>name</i></code> and
  <code>:?<i>name</i></code> are shorthands for <code><i>name</i>:
  <i>name</i></code> and <code><i>name</i>: ?<i>name</i></code>: `f(1, unit:
  @cm, :?label)`. A keyword is an identifier, not a reserved word, and the `:`
  may be written right after it (`unit:@cm`). Among the keyword arguments, `...:
  ` and an expression is a **keyword spread**, which gives the entries of a
  record as keyword arguments. See [keyword
  arguments](./functions.md#keyword-arguments).
* In an array literal, `?` and one operand is an **optional element**,
  anywhere among the elements, and in a record literal, a key, `:`, `?`, and
  one operand is an **optional entry**: the element, or the entry, where
  the operand produces a value, and nothing at all where it produces `void`,
  as for an optional argument (with the same rules for the operand). So
  `[a, ?b, c]` has two elements or three, and `{ a: 1, b: ?x }` has the
  key `b` only where `x` has a value; `{ :?x }`, the shorthand, is
  `{ x: ?x }` (see
  [record](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)).
  An omitted element leaves no hole (the elements after it moving up), and an
  omitted entry removes nothing (an earlier entry or spread's property of the
  same key stays). A `?` marks no key, nor a spread (`{ ?a: 1 }` and `[...?x]`
  are syntax errors), and at the start of an expression, `[?x]` is an array
  literal with one optional element.
* An array literal may end with **indexed entries**, after its elements,
  spreads, and runs of holes (if any), each an index, `:`, and a value,
  which set the element at that index of the array the rest of the literal
  makes: `[...xs, 0: first, (n - 1): last]`. The index is an `int` literal
  that is not negative, or an expression in parentheses whose value must be
  such an `int` (anything else there is a syntax error, or for a
  parenthesized expression a runtime error). An index at or beyond the
  length lengthens the array, with holes before it, up to the most an array
  may hold (see [limits](../limits.md)); with two entries of the same
  index, the later one wins. The value is an expression; `hole`, which puts
  a hole at the index; or `?` and one operand, an **optional value**, as
  for an optional element, which puts the operand's value at the index, or,
  where it [produces `void`](./evaluation.md#producing-void), omits the
  entry, as for an optional entry of a record: the array is as the rest of
  the literal made it, so `[1, 2, 3, 1: ?void]` and `[1, 2, 3, 5: ?void]`
  are both `[1, 2, 3]`. The indexed entries come
  last: an element, a spread, or a run of holes after one is a syntax
  error. Each index is evaluated before its value, left to right after the
  rest of the literal. (A literal's <code><i>int</i>:</code> is an indexed entry
  only directly in its brackets: `[c ? 1 : 2]` is a conditional, and a word
  followed by `:`, `[x: 1]`, is a syntax error, an index needing
  parentheses, `[(x): 1]`.)
* Nothing else in a literal holds an expression: not the digits of a `blob`
  or `hash` value, nor the tag before them (`#0x[fid1: (b)]` and `#0x[(t): 01]`
  are syntax errors), and not
  the text of a string or of a quoted symbol or tag (a string has no
  interpolation).
* A compound literal (an array, a record, or a pickle) is a **value** when each
  of its value positions holds a literal value by itself (a nested compound
  literal being a value by this same rule), its key positions hold literal keys
  and tags, and it has no `delete` entry and no spread entry; it then denotes
  that value, as in FVAL1, and a repeated key in a record is a syntax error.
  Otherwise it is a **computed value**: one with a variable, a literal with
  something applied to it, or a parenthesized expression at a value position, a
  part at a key position, a `delete` entry, or a spread entry, directly or
  within a nested compound literal (which is then a computed value itself):
  `[it]`, `[[1, 2][0]]`, `[(1)]`, `{ (k): 1 }`, `[{ a: delete }]`, `[...it]`. A
  pickle's payload in parentheses is the payload's own syntax, not a value
  position: an expression there which is a literal by itself is just that value,
  so `#Tag@1(1)` is a value as it is in FVAL1 (and so is `#Tag@1((1))`,
  parentheses being syntax only), and any other makes the pickle a computed
  value. A `quant` and a `#hash[...]` are the same: a value if what is after the
  `:` is by itself a literal of a number, or of a `blob`, and the unit or the
  tag is no part, and otherwise a computed value. So is a `char`, a value if
  what is in its parentheses is by itself a literal, which must be of one code
  point. A computed value is evaluated left to right; the calls it is made of
  are on [desugaring](./desugaring.md#literals-with-expressions-in-them).
* A literal with a part which is itself a literal, and is nothing which its
  place takes, is an **impossible literal**: no value can be made of it,
  whatever its other parts are. It is a syntax error, and not an error as the
  program runs: `#quant(m: "x")`, `#char("ab")`, `[hole * "x"]`, `[(-1): 2]`,
  `{ (3): 1 }`, `[...3]`, `#(f())(void)`. So is one with
  [`void`](./evaluation.md#producing-void) where a part must be a value, as in
  that last one, and an array which is too long by its literal parts alone. A
  message is held to the same, `#.m(...3)`, though it is no literal as a part of
  another. So are the argument spreads, keyword spreads, and computed keywords
  of a call, `f(...3)`, but not the rest of one, `f(void)`. The error is located
  at the part, and its text is that of a runtime error for the same thing, or
  one which the syntax has (see [errors](./errors.md#syntax-errors)). A literal
  whose value can be made is no error, though it be an odd one:
  `{ a: 1, ("a"): 2 }` is a record. And only a part which is a literal by
  itself, in parentheses or not, is held to this: `#char("a" + 1)` is an error
  as it runs. A [template](./templates.md) is not a literal, but a call which
  makes a string. Its holes' keyword spreads and computed keywords are held to
  the same as a call's, `${1, (3): 1}`, and what else is wrong with a hole is an
  error as it runs.
* A **parenthesized expression** is `(` then a single expression (not a list of
  statements, so a `;` inside the parentheses is a syntax error, as is an empty
  `()`) then `)`. It evaluates to that expression's result, and what follows the
  `)` applies to that: `(it[@a]).length`, `((1)).class`. Inside the parentheses,
  a variable is the reference it is anywhere else. Where an expression may
  begin, a `(` always opens a parenthesized expression; a pickle and a `blob`,
  `hash`, `quant`, or `char` value begin with a `#`, so a lone `[` there always
  begins an array. A `/` begins nothing but a comment.
* What follows a literal applies to the literal's value, as a whole: after a
  pickle with an array or record payload, a getter call applies to the
  pickle, not the payload (see
  [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax)).
* Whitespace is allowed between any two tokens of an expression, so `it [1]`
  and `it[ 1 ]` mean the same as `it[1]`. As with values, a string
  or a number is a single token, in which whitespace is no separator. So is an
  unquoted symbol, and a `.` can belong to the token of a symbol:
  `@sym.string` is a single token, not a getter call on a literal.
  Parentheses, `(@sym).string`, set the literal apart from the getter call,
  as the
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#flan-syntax)
  page describes. A number takes a `.` only where a digit directly follows it,
  so `1.class` and `1.5.class` are getter calls on `1` and `1.5`, as the
  [`int`](../../src/flan-system/skeletons/core/base/Int.flan#flan-syntax) and
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan#flan-syntax)
  pages describe.

## Getter calls, method calls, bracket forms, and calls

Each of these four forms (with the slice forms, a kind of bracket form) follows
an expression and applies to its value, the receiver, as a call of a method of
it (see [desugaring](./desugaring.md#access-forms)). What each is written with
is an operator: the `.` of a method call or a getter call is the **method call
operator**, the `[...]` of a bracket form or a slice form is the
**compound-value access operator**, and the `(...)` of a call is the **call
operator**. These three, the binary operators (`??`, and the
[comparison](./operators.md#comparison-operators),
[boolean](./operators.md#boolean-operators),
[arithmetic](./operators.md#arithmetic-operators),
[bitwise](./operators.md#bitwise-operators), and
[coercion](./operators.md#the-coercion-operator-as) operators: `:==:`, `==`,
`&&`, `+`, `&`, `as`, `instanceof`, and the rest), the `?` of the [conditional
operator](./operators.md#the-conditional-operator), and the `?` of the [presence
test](./operators.md#the--operator) are the **expression operators**: an
expression operator is what may follow an expression to go on with it.

* `.name(arguments)` is a **method call**. It applies a named method to the
  receiver, with zero or more arguments, each an expression or an argument
  spread (see [expressions](#expressions)), whose result may be any value (the
  method decides what it accepts): `it.hash(@fid1)`, `it.hash(it[@algorithm])`,
  `it.hash(...it[@args])`. Which methods a value has is a matter of its
  [class](../../src/flan-system/skeletons/core/base/Class.flan), whose page in
  the [reference](../../src/flan-system/skeletons/core/base.flan) specifies
  them, and a method the receiver's class does not have is a runtime error. A
  trailing comma in the argument list is a syntax error.
* `.name` is a **getter call**, which calls the receiver's **getter**, the
  method `get name`: it retrieves a named property of the receiver itself, such
  as its length or its class, as the getter of that name yields it. A getter
  call whose getter the receiver's class does not have is a runtime error, and
  since a getter is a method of its own name, so is a method call with the same
  name: `.hash` without parentheses calls a getter no class has, and
  `.length()` calls a method `length`, which no class has either. In
  particular, `.name` is never a
  way to get at a record property; records are always accessed with the bracket
  form.
* `[key]` is the **bracket form**: it looks up an element or property by key or
  index. The key is one expression, as a method's argument is (see
  [expressions](#expressions)): `it[@x]`, `it[2]`, `it[k]`, and `it[it[@n]]` are
  all well-formed. The brackets hold exactly one, so a spread argument is
  written in the method call the bracket form is, `it."op []"(...k)`. Which keys
  a value takes is a matter of its class, checked when the bracket form is
  applied: a key of the wrong class, such as the `float` in `it[1.5]` or a string
  on an array, is a runtime error, whether the key is a literal or the result of
  an expression. Where the key or index does not exist, the bracket form
  [produces `void`](./evaluation.md#producing-void), so that `??` gives a
  default (`it[@name] ?? "anonymous"`), and anywhere a value is required, the
  `void` is the error it is there.
* `[start..end]` and `[start..!end]` are the **slice forms**: on an
  [array](../../src/flan-system/skeletons/core/base/Array.flan), a
  [string](../../src/flan-system/skeletons/core/base/String.flan), or a
  [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan), each yields a
  value of the receiver's type holding its elements (code points, bytes) from
  index `start` through `end`, included with `..` and not included with `..!`.
  With no end (`[start..]`, `[start..!]`), the slice runs to the end of the
  value; with no start (`[..end]`, `[..!end]`), the start is `0`. A slice with
  neither (`[..]`, `[..!]`) is a syntax error, since it would be the value
  itself. The start and the end are each one expression, which a `..`, a `..!`,
  or the `]` ends, so `it[n - 1..n + 1]` needs no parentheses; `..` and `..!`
  are each one token, and not operators, so an inclusive end which is a negation
  is written in parentheses (`it[0..(!x)]`). The start must be a non-negative
  `int`, and the end an `int` not less than the start; both ends are clamped to
  the length, as the [data model](./shared-methods.md#slices) defines
  them. A slice form is never in a position which [accepts
  `void`](./evaluation.md#producing-void) on its own account: it has no form
  which produces `void`.

  A number takes a `.` only where a digit directly follows it, so `0..3` is
  `0`, `..`, and `3`, and a slice form needs no spaces around its
  separator. `...` always tokenizes as the ellipsis (the
  [spread](#expressions) token): in `1...2`, the number stops before the
  first `.`, and then `...` is read, so `x[1...2]` is a syntax error at the
  `...`.

  ```console
  $ flan
  > [10, 20, 30, 40][1..2]
  [
    20,
    30
  ]
  > "abcdef"[2..!4]
  "cd"
  > #0x[010203][1..]
  #0x[0203]
  > [1, 2, 3][..!2]
  [
    1,
    2
  ]
  ```
* `(arguments)` is a **call**: it calls the receiver. The arguments are a
  method's: zero or more, each an expression, an argument spread, or an optional
  argument, with no trailing comma. An
  [`object`](../../src/flan-system/skeletons/core/base/Object.flan) can be
  called exactly when it has the method `op ()`, and a
  [function](../../src/flan-system/skeletons/core/base/Function.flan) is such an
  object; calling anything else is a runtime error. A call may follow any
  expression, and any of the four forms may follow it: `(f)(1)`, `it[@f](1)`,
  `f(1)(2)`, `f(1).length`. In a [top-level
  program](./programs.md#top-level-programs) or a block, a `(` at the start of a
  line begins a new expression, as anything at the start of a line does, so a
  call's `(` is on the line of what it calls.
* <code>(&#42;<i>message</i>)</code> is the **application of a message**:
  it calls the receiver's method which the message names, with the
  message's arguments, as the method call written out would; the message
  is an expression, and the only thing in the parentheses (see
  [applying a
  message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)):
  `it(*m)`, `it(*#.hash(@fid1))`, `it(*ms[0])`. After a method call's name, the
  parentheses hold its arguments, never a message: `(it.length)(*m)` applies one
  to a getter's value.
* In a method call and in a getter call, the `name` after the `.` is an
  identifier or a string literal, the quoted form a record key, a tag, or a
  symbol's name may also take: the string's content is the name, so
  `it."length"` is `it.length`, and the quoted form is how a name which
  is not an identifier, such as `op []` or `get length`, is written. It
  reaches only Flan's methods, never anything of the implementation's:
  `it."constructor"` is as much an error as `it.constructor`.

## Construction: `new`

<code>new <i>class</i>(<i>arguments</i>)</code> makes an instance of a
[class](../../src/flan-system/skeletons/core/base/Class.flan), with the
arguments (see [desugaring](./desugaring.md#access-forms) for the call it is).

* **The class** is a name, a variable's or a namespace's binding
  (`new Error(p)`, `Error` being in every program's
  [universal prelude](./imports.md#the-universal-prelude), or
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
* `new` is a [reserved word](./grammar.md#reserved-words).

Which classes make instances, and of what arguments, is a matter of the class
(see
[construction](../../src/flan-system/skeletons/core/base/Class.flan#construction)):
of the built-in classes, today the two are
[`Error`](../../src/flan-system/skeletons/core/base/Error.flan) and
[`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan);
and a class a program defines with a [class statement](./classes.md) makes its
objects this way. A `new` of a class which makes none (the abstract classes, the
classes of the data types, and the classes of objects only the system makes) is
a runtime error, and so is a `new` of a value which is not a class.

```console
$ flan
> new Error(#my.Oops@1 { x: 1 }).problem
#my.Oops@1 {
  x: 1
}
> new Int(1)
(entry #2):1:1-10: Cannot make an instance of class `Int` with `new`.
```

## Examples

Getter calls and bracket forms, alone and in chains:

```console
$ flan
> const xs = ["a", "b", "c", "d"]
> xs.length
4
> xs.class.name
@Array
> xs[2]
"c"
> { x: 10.2, y: 56.7 }[@x]
10.2
> [null, { x: [0, 10, 20] }][1][@x][2]
20
> #Donut@2 { filled: false, coated: true }.payload[@filled]
false
```

A key or a method's argument is an expression, evaluated in the same
environment:

```console
$ flan
> const r = { algorithm: @fid1, data: [1], items: [7, 8, 9], k: @items, n: 1 }
> r[@items][r[@n]]
8
> r[r[@k]].length
3
> r[@data].hash(r[@algorithm]).tag
@fid1
> r[@data].hash(...[r[@algorithm]]).tag
@fid1
```

A getter call or a bracket form applies to a literal as to any expression:

```console
$ flan
> [1, 2, 3].length
3
> { a: 1 }[@a]
1
> "漢字".displayWidth
4
> #0x[0102].hash(@fid1)
#base64[fid1: KdJr7hLONnD0-f-2ePfvTurFHof7Lrmo6rFbiXoDqig]
```

A getter call applies to a parenthesized expression:

```console
$ flan
> (1).class.name
@Int
> (-42).class.name
@Int
> const r = { a: [1, 2] }
> (r[@a]).length
2
> ((r)[@a])[1]
2
> (@sym).string
"sym"
> @sym.string
@sym.string
```

Expressions in a literal make it a computed value, built when it is evaluated:

```console
$ flan
> const x = [10, 20]
> { first: x[0], n: x.length }
{
  first: 10,
  n: 2
}
> [hole * 2, [1, 2].length]
[
  hole * 2,
  2
]
```

Spread entries place an array's elements, or a record's properties, among the
literal's own:

```console
$ flan
> const xs = [1, hole]
> [...xs, 3, ...xs]
[
  1,
  hole,
  3,
  1,
  hole
]
> { ...{ a: 1, b: 2, c: 3 }, b: 3, c: delete }
{
  a: 1,
  b: 3
}
> #Pair@1 [...[1, 2], ...args]
#Pair@1 [
  1,
  2
]
```

## Errors

The syntax errors of expressions, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot use `<word>` as a name: it is a reserved word.`` -- A
  [reserved word](./grammar.md#reserved-words) where a `name` refers to
  something rather than declaring it: as a variable, where the word is no form
  of an expression of its own (`[unused]`, `(unused)`, `1 + export`); as the
  name of a [shorthand
  entry](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  or of a keyword argument's shorthand (`{ :if }`, `f(:if)`); after `breaker`
  or a named `break` (`breaker if`); and as the name of a
  [guard](./guards.md#where-a-guard-is-written), wherever it is written
  (`fn f(x :: this)`, `fn f() :: this => 1`, `const x :: this = 1`,
  `x :: this`). Located at the word.
* ``Cannot use `void` as the guard of an expression.`` -- A [guard
  check](./guards.md#guard-checks) whose guard is written as `void`, with a `?`
  before it or not (`x :: void`, `x :: ?void`). To allow `void`, write a guard
  with a `?` before it (`x :: ?Int`). Located at the `void`.
* ``Cannot apply a message in a method call: to apply one to the value of
  a getter, write `(<target>.<name>)(*<message>)`.`` -- A method call whose
  arguments begin with `*` (`it.m(*msg)`), where only a
  [call](#getter-calls-method-calls-bracket-forms-and-calls) applies a
  message. Located at the `*`.
* ``Cannot use `*` except as the only argument of a call, as
  `<target>(*<message>)`.`` -- An
  [application of a
  message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)
  with other arguments (`f(*msg, 1)`, `f(1, *msg)`), or a `*` in the arguments
  of a `new` or of a message. Located at the `*`.
* ``A slice needs a start, an end, or both; `x[<separator>]` would be `x`
  itself.`` -- A [slice
  form](#getter-calls-method-calls-bracket-forms-and-calls)
  with neither a start nor an end (`it[..]`, `it[..!]`). _separator_ is
  `..` or `..!`, as written. Located at the separator.
* ``A record entry needs a `:`; write `:<name>` for `<name>: <name>`.``
  -- A record literal's entry which is a name alone, an identifier which is
  not a reserved word followed by a `,` or the `}` (`{ a }`, `{ x: 1, a }`),
  a reserved form; the [shorthand
  entry](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  for `a: a` is `:a`. Located at the name.
* ``Cannot use a spread in a bracket form; write it in a method call,
  `."op []"(...)`.`` -- A `...` at the start of a
  bracket form's key (`it[...k]`), where an
  [argument spread](#expressions) is not allowed. Located at the
  `...`.
* ``A `new` must be followed by a class, as a name or in parentheses, and
  its arguments: `new <class>(<args>)`.`` -- A
  [`new`](#construction-new) followed by neither a name (a
  variable's, or a namespace's binding, `ns.name`) nor a parenthesized
  expression. Located at the `new`.
* ``A `new`'s class must be a name or be in parentheses: write `new
  (<class>)(<args>)`.`` -- A `new` whose class goes on with a getter call, a
  method call, or a bracket form before its arguments (`new a.b(1)`).
  Located at the `new`.
* ``A `new` must give its class's arguments in parentheses, even none:
  `new <class>(<args>)`.`` -- A `new` whose class has no argument list after
  it (`new Error`). Located at the `new`.
