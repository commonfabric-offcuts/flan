How Flan extends FVAL1
======================

Flan starts from FVAL1 and adds to it. Everything it does not add is
FVAL1's: the text encoding, the tokens, whitespace, and comments, and the
syntax of every literal value, as the [FVAL1](../formats/fval1/README.md)
chapter specifies them. The additions:

* **Method calls.** A value may be followed by a method call
  (`.name(arguments)`), or by one of the forms that stand for one, a getter call
  (`.name`), a bracket form (`[key]`), or a call (`(arguments)`), each of which
  picks out something about the value before it, and may itself be followed by
  another: `[1, 2, 3].length`, `it[@x][2]`. A method call's or a call's
  arguments and a bracket form's key are expressions: `it[@items][it[@n]]`.
  FVAL1 has none of these; the methods are Flan's, and the
  [reference](../../src/flan-system/skeletons/core/base.flan) specifies those
  of each type's class.
* **Variables.** An identifier where a value could begin, other than one of
  the [reserved words](./grammar.md#reserved-words) (the value syntax's and
  Flan's own), is a variable: a reference to a binding, such as `it` or
  `stdout`. In FVAL1, such a word is a syntax error. A variable
  of any name, an identifier or not, is also written
  <code>#ident("<i>name</i>")</code>.
* **Environments.** An expression is evaluated in an environment, which binds
  names to values. The [global
  environment](./grant.md) binds none: a
  program [imports](./imports.md#imports) what it uses, and the context running
  the
  evaluation binds its own names beside the imports, as `fvi` binds `it` to
  the value read.
* **Parentheses.** `(` expression `)` is an expression, which a getter call
  or any of the other forms may follow: `(1).class`, `(it[@a]).length`.
* **Quoted member names.** The name after a `.` may be a quoted string, as a
  record key may: `it."length"` is `it.length`, and a name which is not an
  identifier is written this way.
* **Everything applied to a value is a method call.** A getter call, a bracket
  form, and a call are not operations of their own: `a.name` is another way to
  write `a."get name"()`, `a[k]` is another way to write `a."op []"(k)`, and
  `f(x, y)` is another way to write `f."op ()"(x, y)`, each a call of the method
  so named (see [desugaring](./desugaring.md#access-forms)). A
  [function](../../src/flan-system/skeletons/core/base/Function.flan) is an
  object which has the method `op ()`.
* **Tags beyond the tag rule.** A pickle or hash tag, or a `quant` unit,
  in a literal may be outside its FVAL1
  [tag syntax](./values.md#tags), unquoted or quoted
  (`#com.example.Draft {}`, `#"widget"(1)`, `#"Odd Tag"(1)`,
  `#quant("a b": 1)`),
  as the
  [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax),
  [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax),
  and
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax)
  pages describe. Such a value is a value like any other, but FVAL1 cannot write
  it; the [`debug` form](../formats/debug.md) can.
* **Computed values.** Inside a compound literal, an array element, a record
  value, and the count of a hole run each hold an expression, without
  parentheses: `[it, 1]`, `{ n: it.length }`, `[hole * n]`. A record key and a
  pickle's tag hold an expression only in parentheses, `{ (k): 1 }`, `#(t)(1)`,
  since a word there is the key or the tag itself; and the parentheses of the
  payload of a pickle hold an expression (`#Tag@1(it.length)`,
  `#EpochDay@1(it[@day])`). So does what follows the `:` of a `quant`, whose
  unit may be an expression in parentheses (`#quant((u): n * 2)`), and so do the
  parentheses of a `char` (`#char(n + 1)`). A literal with any expression in it
  other than a literal value is a **computed value**, which builds its value
  each time it is evaluated. In FVAL1, a word other than the reserved ones is a
  syntax error inside a literal, nothing follows a value there but a `,` or the
  closing bracket, a `(` in any of these places is a syntax error, and a
  payload's parentheses hold only a value. Each type's page states what each of
  its positions takes. A
  [message](../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax)'s
  arguments are written as a call's, and hold expressions, so a message is made
  each time it is evaluated (`#.m(it)`, `#.(name)(...args, (k): 1)`).
* **A `hash` of a `blob`.** <code>#hash[<i>tag</i>: <i>blob</i>]</code> is a
  `hash` whose payload is an expression's value, a `blob`, and whose tag may be
  an expression in parentheses: `#hash[fid1: b]`, `#hash[(t): b]` (see
  [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax)).
  FVAL1 has no such form: there, `hash` after a `#` is a pickle's tag, and not a
  valid one.
* **`delete` entries.** In a record literal, the reserved word `delete` may
  stand in place of a property's value, `{ a: 1, a: delete }`, meaning that
  the record has no property with that key, as the
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  page describes. A record literal with one is a computed value too. In FVAL1,
  `delete` there is a syntax error.
* **Spread entries.** In an array or record literal, `...` and an expression
  may stand among the elements or the entries: `[...it, 1]`,
  `{ ...it, a: 1 }`. A spread entry places the elements of an array, or
  the properties of a record, where it stands, as the
  [`array`](../../src/flan-system/skeletons/core/base/Array.flan#flan-syntax)
  and
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  pages describe, and a literal with one is a computed value too. Among a method
  call's or a call's arguments, the elements of an array may be spread the same
  way: `it.f(...args)`. A spread of a value of another class converts it first,
  by [`as`](./operators.md#spreads-and-as). In FVAL1, `...` is a syntax error.
* **The `void` wrangler.** `a ?? b` is what `a` produces, or what `b`
  produces if `a` [produces `void`](./evaluation.md#producing-void):
  `intrinsics.iota().name ??
  "(unnamed)"`. In FVAL1, a `?` is a syntax error.
* **Comparison operators.** `a :==: b`, `a :<: b`, `a == b`, `a < b`, and
  ten more say whether two values are equal and how they are ordered, as the
  [comparison operators](./operators.md#comparison-operators) section describes:
  `it.length :>: 3`. In FVAL1, none is a token.
* **Boolean operators.** `a && b` and `a || b` are the "and" and "or" of two
  `boolean`s, evaluating `b` only if it decides the result, as the
  [boolean operators](./operators.md#boolean-operators) section describes:
  `it.length > 0 && it[0] == 1`. In FVAL1, neither is a token.
* **The conditional operator.** `c ? a : b` is `a` if `c` is `true` and `b`
  if it is `false`, evaluating only the one chosen, as the
  [conditional operator](./operators.md#the-conditional-operator) section
  describes:
  `it.length > 0 ? it[0] : @none`. In FVAL1, `?` is not a token.
* **Arithmetic operators.** `a + b`, `a - b`, `a * b`, `a / b`, `a % b`,
  and `a ** b` are the sum, difference, product, quotient, remainder, and power
  of two `int`s or two `float`s, and `+` and `-` also take a `char`, as the
  [arithmetic operators](./operators.md#arithmetic-operators) section describes:
  `it.length - 1`. In FVAL1, `+` and `-` are only a number's sign, `/`, `%`, and
  `**` are not tokens, and `*` is only part of a run of holes.
* **Bitwise operators.** `a << b`, `a >> b`, `a & b`, `a ^ b`, and `a | b`
  are the shifts and the bitwise "and", "exclusive or", and "or" of two
  `int`s, as the [bitwise operators](./operators.md#bitwise-operators) section
  describes:
  `it & 0xff`. In FVAL1, none is a token.
* **The coercion operator.** `x as C` converts a value to a class, as the
  [coercion operator](./operators.md#the-coercion-operator-as) section
  describes:
  `it.length as Float`. The word `as` is reserved. In FVAL1, `as` is a
  word like any other, and so a syntax error.
* **Prefix operators.** `!a` is the logical "not" of a `boolean`, `~a` the
  bitwise "not" of an `int`, and `-a` and `+a` the negation and the value
  itself of an `int` or a `float`, each a method call on the expression
  after it, as the [prefix operators](./operators.md#prefix-operators) section
  describes:
  `!(it.length :>: 3)`, `-it[0]`. A sign directly before a number is part
  of the number, as in FVAL1, unless it follows an operand, where it is the
  binary operator. In FVAL1, `!` and `~` are not tokens, and a sign which is
  not directly before a number is an invalid number.
* **Statements.** Several statements, one per line or separated by `;`,
  are evaluated in order: `it.class; it.length`. A statement is an
  expression, a declaration, or a function statement. In a top-level
  program and in a block, a line break outside every delimiter and comment
  ends a statement, as the [top-level
  programs](./programs.md#top-level-programs)
  section describes; everywhere else, it is whitespace, as in FVAL1.
* **Doc comments.** A run of three or more `-`, ending its line, opens a
  doc comment, which documents the file or a declaration, as
  the [doc comments](./doc-comments.md#doc-comments) section describes. In
  FVAL1, a `-` not before a number is an invalid number.
* **Declarations.** <code>const <i>name</i> = <i>expression</i></code> is a
  statement which binds a name to a value for the statements after it, as the
  [`const` declarations](./declarations.md#const-declarations) section
  describes: `const n =
  it.length; [n, n]`. <code>let <i>name</i> = <i>expression</i></code> declares
  a variable, which an assignment, <code><i>name</i> = <i>expression</i></code>,
  may change, as the [`let` declarations and
  assignments](./declarations.md#let-declarations-and-assignments)
  section describes. The words `const` and `let` are reserved.
* **Blocks.** <code>{ <i>statement</i>; ... }</code> is an expression made of
  statements, in a scope of its own, which produces the value of a final
  <code>=> <i>expression</i></code> statement, or `void` without one, as the
  [blocks](./blocks.md#blocks) section describes: `{ const n = it.length; => [n,
  n] }`. A `{` begins a block unless what follows it makes a record. In FVAL1,
  `{` always begins a record, and `=>` is not a token.
* **`if`.** <code>if (<i>test</i>) <i>block</i> else <i>block</i></code> is an
  expression which evaluates the test, a `boolean`, and then one of the blocks,
  producing what it produces, as the [`if`](./blocks.md#if) section describes:
  `if (it.length > 2) { => @long } else { => @short }`. The words `if` and
  `else` are reserved.
* **`block` and named `break`.** <code>block <i>name</i> { ... }</code> is an
  expression which evaluates its block. Inside the block, <code>break
  <i>name</i> <i>expr</i></code> or <code>break <i>name</i></code> ends it at
  once, as the [named blocks](./blocks.md#named-blocks-and-break) section
  describes. The words
  `block` and `breaker` are reserved.
* **`while`.** <code>while (<i>condition</i>) <i>block</i></code> is an
  expression which evaluates its block again and again while its condition, a
  `boolean`, is `true`. Inside it, `break` ends the `while` early, and
  `continue` ends the current time round, as the [`while`](./blocks.md#while)
  section describes. The words `while`, `break`, and `continue` are reserved.
* **Functions.** <code>fn <i>name</i>(<i>args</i>) <i>block</i></code>, or
  <code>=> <i>expression</i></code> in place of the block, is an expression
  whose value is a new function. A call of the function evaluates the block or
  the expression, with the declared arguments bound to the values passed, as the
  [functions](./functions.md#functions) section describes: `(fn (x, y) => x +
  y)(1, 2)`. A statement which is a named `fn` and nothing else is a function
  statement, which binds the name, as a `const` does. The word `fn` is reserved.

A literal never carries the `fval1:` format prefix, which names a text of
FVAL1 rather than a part of a program.
