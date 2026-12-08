Expressions
===========

An expression is a variable, a literal, a [template](./templates.md#templates),
a
parenthesized expression, or one of the [keyword
forms](./blocks.md#keyword-forms) (a block, an `if`, a named block, a
`while`, a function, and the escapes `break`, `continue`, and `return`); or
it is an expression followed by a getter call, a method call, a bracket
form, or a call, which applies to the value of the expression before it, its
**receiver**; or it is a [prefix operator](./operators.md#prefix-operators) and
the
expression after it, its operand; or it is two or more of those with binary
operators between each and the next, as the
[operator clusters](./operators.md#operator-clusters) allow; or it is a
[conditional](./operators.md#the-conditional-operator), `c ? a : b`. The names
in
backticks below are those of the [grammar](./grammar.md#grammar).

* A `variable` is an [identifier](../data-model/README.md#identifiers) (a
  letter or `_` followed by letters, digits, and `_`, such as `it`, `x_1`,
  or `_`), which names a binding in the environment the expression is
  evaluated in. Which names are bound is the program's and the evaluating
  context's business: a program [imports](./imports.md#imports) what it uses,
  and `fvi`
  binds `it` to the value that was read (not with `--no-read`), as its
  [manual](../fvi/README.md#expressions) describes. The words of Flan's
  statements and keyword forms (`const`, `let`, `if`, and the rest; see
  [`const` declarations](./declarations.md#const-declarations)), and the
  words of [classes](./classes.md) (`class`, `final`, `public`, and `this`,
  which in a class's code is the object, and is a syntax error elsewhere),
  are never variables, and nor
  are the words the value syntax reserves (`true`, `false`, `null`,
  `undefined`, `infinity`, `nan`, and `void`): the first six are literals,
  and `void` is an expression which produces `void` (the empty
  [block](./blocks.md#blocks), as `{ void }` is). As an array element or a
  record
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
  [`const` declaration](./declarations.md#const-declarations). (The name after a
  `.`, a
  record key, and a symbol each take a string for that, and a pickle's
  tag a quoted tag, so the form is not written there.) This is the general
  way to write a variable, since a binding's name may be
  any string, and the identifier by itself is the common way, for a name
  which is an identifier and not a reserved word. The two mean the same:
  `#ident("it")` is `it`, and each is the reference to the binding of that
  name which is in scope where it is written, an environment's or a
  [declaration](./declarations.md#const-declarations)'s. `#ident("a b")`,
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
* The payload of a pickle, `formPayload` in the [grammar](./grammar.md#grammar),
  in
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
  first argument. So a function passes on an optional parameter it was given
  or not: `fn g(a, ?b) => f(a, ?b)`. The `?` before the operand marks it as one
  which may produce `void`, as the `?` before an
  [optional parameter](./functions.md#functions)'s name marks one which may be
  omitted;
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
  as keyword arguments. See [keyword
  arguments](./functions.md#keyword-arguments).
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
  where it [produces `void`](./evaluation.md#producing-void), a hole there
  (lengthening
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

## Core syntax and transformations

Flan is designed around a small **core syntax** which has as few
[operators](#getter-calls-method-calls-bracket-forms-and-calls) as can be
managed: a variable, a literal, or a parenthesized
expression, and the method call `.name(arguments)` applied to an expression,
where `name` is an identifier or a string and each argument is an expression
or an argument spread. (This section is about expressions. A
[`const` declaration](./declarations.md#const-declarations) and a
[function statement](./functions.md#function-statements) are statements, and no
form of
expression is defined by them or defines them.) A variable's two spellings, the
identifier and `#ident("<name>")`, are one form written two ways: neither
is defined by the other, and neither is an operator form.
A construction is core syntax too, not an operator: it is the literal's own
syntax, with expressions where values would be, `void` where a property's
value would be, or spread entries among its elements or entries, and it means
the value it builds, as the [evaluation](./evaluation.md#evaluation) rules say.
The [`void` wrangler](./operators.md#the-void-wrangler), `a ?? b`, is core
syntax as well,
and is an operator: it is what `a` produces if that is a value, and
otherwise what `b` produces, and it cannot be a call of a method of `a`,
since where `a` produces `void` there is no receiver to call one on.
So are the forms that direct evaluation, each of which is the node of the
[Flan AST](./ast.md) it parses to: a [block](./blocks.md#blocks), an
[`if`](./blocks.md#if), a
[function](./functions.md#functions), the loop that a
[`while`](./blocks.md#while) is made of, and
the test of whether an expression produces `void` that the
[`?` operator](./operators.md#the--operator) is made of (see
[from text to nodes](./ast.md#from-text-to-nodes)).
Every other form is defined by a transformation into the core syntax rather
than by a meaning of its own, most as a call of a method whose name the form
gives:

* The getter call `a.name` is defined as `a."get name"()`: a call, with no
  arguments, of the method whose name is `get`, one space, and the name
  written after the `.`. A method so named is a **getter**.
* The bracket form `a[k]` is defined as `a."op []"(k)`: a call of the method
  `op []` with the key as its one argument; except that in a position which
  [accepts `void`](./evaluation.md#producing-void), it is defined as `a."op
  ?[]"(k)`, a call
  of the method `op ?[]`.
* The call `f(x, y)` is defined as `f."op ()"(x, y)`: a call of the method
  `op ()` with the same arguments.
* The construction `new C(x, y)` is defined as `C."op new"(x, y)`: a call of
  the class's own method `op new` with the same arguments (see
  [`new`](#construction-new)).

A [comparison](./operators.md#comparison-operators),
[arithmetic](./operators.md#arithmetic-operators),
[bitwise](./operators.md#bitwise-operators), or
[coercion](./operators.md#the-coercion-operator-as) operator is defined by a
transformation too, as a call of a method of the
[intrinsics object](../runtime/intrinsics.md) and not of an operand (written
`intrinsics` here, though the transformation reaches the object without
looking up any variable): `a :==: b` is defined as
`intrinsics."infix :==:"(a, b)`, `a + b` as `intrinsics."infix +"(a, b)`,
`x as C` as `intrinsics."infix as"(x, C)`, `x instanceof C` as
`intrinsics."infix instanceof"(x, C)`, and each of the others likewise, its
method named `infix`, one space, and the operator. An arithmetic or bitwise
operator's method calls the first
operand's method of the same operator (`op +`, `op **`, `op &`, and so on)
with the second; a comparison's compares the two as its section describes.

A [template](./templates.md#templates) is defined by a transformation too, as a
call of
the intrinsics object's method `interpolate`, with an array of the
template's literal pieces and then a record for each of its holes:
`` `a${x}b` `` is defined as `intrinsics.interpolate(["a", "b"], { value: x })`.

A [prefix operator](./operators.md#prefix-operators) is defined by a
transformation too, as a call of a method of its operand, with no
arguments: `!a` is defined as `(a)."op !"()`, `~a` as `(a)."op ~"()`, `+a`
as `(a)."op +"()`, and `-a` as `(a)."op -"()`.

The [boolean operators](./operators.md#boolean-operators) and the
[conditional operator](./operators.md#the-conditional-operator) are defined as
`if`s, and
`a?` as a call of `op !` on the test of whether `a` produces `void`, as
their sections describe. `break`, `continue`, and `return` are each a call
of the method `break` of a [breaker](../runtime/breaker.md), as the
[named blocks](./blocks.md#named-blocks-and-break) section describes.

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

## Getter calls, method calls, bracket forms, and calls

Each of these four forms (with the slice forms, a kind of bracket form)
follows an expression and applies to its value, the receiver. What each is
written with is an operator: the `.` of a method call or a getter call is
the **method call operator**, the `[...]` of a bracket form or a slice form
is the **compound-value access operator**, and the `(...)` of a call is the
**call operator**. These three, the binary operators (`??`, and the
[comparison](./operators.md#comparison-operators),
[boolean](./operators.md#boolean-operators),
[arithmetic](./operators.md#arithmetic-operators),
[bitwise](./operators.md#bitwise-operators), and
[coercion](./operators.md#the-coercion-operator-as) operators: `:==:`, `==`,
`&&`, `+`,
`&`, `as`, `instanceof`, and the rest), the `?` of the
[conditional operator](./operators.md#the-conditional-operator), and the `?` of
the
[presence test](./operators.md#the--operator) are the **expression operators**:
an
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
  [accepts `void`](./evaluation.md#producing-void), it stands for `."op
  ?[]"(key)` instead:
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
  clamped to the length, as the [data
  model](../data-model/README.md#methods-of-each-type)
  defines them. A slice form is never in a position which
  [accepts `void`](./evaluation.md#producing-void) on its own account: it has no
  form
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
  argument, with no trailing comma. An [`object`](../runtime/object.md) can be
  called exactly when it
  has the method `op ()`, and a [function](../runtime/function.md) is such
  an object; calling anything else is a runtime error. A call
  may follow any expression, and any of the four forms may follow it:
  `(f)(1)`, `it[@f](1)`, `f(1)(2)`, `f(1).length`. In a
  [top-level program](./programs.md#top-level-programs) or a block, a `(` at the
  start
  of a line begins a new expression, as anything at the start of a line
  does, so a call's `(` is on the line of what it calls.
* In a method call and in a getter call, the `name` after the `.` is an
  identifier or a string literal, the quoted form a record key, a tag, or a
  symbol's name may also take: the string's content is the name, so
  `it."length"` is `it.length`, and the quoted form is how a name which
  is not an identifier, such as `op []` or `get length`, is written. It
  reaches only Flan's methods, never anything of the implementation's:
  `it."constructor"` is as much an error as `it.constructor`.

## Construction: `new`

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
* `new` is a [reserved word](./grammar.md#reserved-words).

Which classes make instances, and of what arguments, is a matter of the class
(see [construction](../runtime/class.md#construction)): of the built-in
classes, today the one is [`Error`](../runtime/error.md); and a class a
program defines with a [class statement](./classes.md) makes its objects
this way. A `new` of a class which makes none (the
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

## Examples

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
