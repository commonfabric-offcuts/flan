Operators
=========

## The `void` wrangler

`a ?? b` is a **`void` wrangler**: it gives a program a value where an
expression may [produce none](./evaluation.md#producing-void). `a` is evaluated
first. If it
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
* `void` as an expression produces `void`, so `void ?? 1` is `1`, and
  `[void ?? 1]` is `[1]`. As a record entry's value, though, `void` is the
  literal's absent entry, so `{ a: void ?? 1 }` is a syntax error: there,
  an operand that may produce `void` goes in parentheses.

```
$ flan --eval '[stdout.iota.name ?? "(unnamed)", iota().name ?? "(unnamed)"]'
[
  "stdout",
  "(unnamed)"
]

$ flan --eval '[null ?? 1, iota().name ?? iota().name ?? 3, (iota().name ?? [1, 2]).length]'
[
  null,
  3,
  2
]

$ flan --eval '"a" ?? stdout.printStr("not printed\n")'
"a"

$ flan --eval 'iota().name ?? [1][5]'
program:1:16-21: Index 5 out of range (length 1).
```

A `void` wrangler's result does not say which operand it came from: when the
first operand may produce a value equal to the alternative, the result is
the same either way. A program which needs to know whether there was a value
uses an alternative that no result can be equal to. An
[`iota`](../runtime/iota.md) is such a thing, being equal only to itself: the
program makes one, keeps it with a
[`const` declaration](./declarations.md#const-declarations), gives it as the
alternative, and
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

## The `?` operator

`a?`, "has a value", is the **presence test**, written after its operand,
which tells whether the operand produces a value: it evaluates `a`, fully,
and its result is `true` if `a` produced a value, or `false` if it
produced [none](./evaluation.md#producing-void), the value itself being
discarded. It is
a test of presence where a [`void` wrangler](#the-void-wrangler) would not
do, as for an optional parameter whose being given matters, not only its
value (`if (x?) { ... }`). The `?` asks its question after what it asks
about; a `?` *before* a name marks one that may be `void`, as an
[optional parameter](./functions.md#functions) (`fn (?x)`) is.

* What `a?` is made of is on [desugaring](./desugaring.md#forms-of-void).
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
* As a record entry's value, the word `void` alone is an absent entry,
  which the literal's syntax reads first, so the test of `void` there is
  written `(void)?`: `{ a: (void)? }` is `{ a: false }`. As an array
  element, `void` is an ordinary expression: `[void?]` is `[false]`.

```
$ fvi --no-read --write-format=compact '[1?, (void)?, stdout.printStr("printed\n")?, (void?)?]
fn f(?x) { if (x?) { return x }; return @none }
[f(1), f()]'
printed
[true,false,false,true]
[1,@none]
```

## Comparison operators

There are fourteen **comparison operators**, in two groups of seven, each
written between two expressions, its operands (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object) for the
call each is). The seven **inter-type** operators, each written between two
colons, compare any two values, of one type or of two, and are never an error
for the types of their operands; the seven **intra-type** operators, written
without colons, compare two values of one type, and two values of different
types (or two `quant`s of different units) are an error. Past that check at the
top, the two groups compare alike, but for `float`s and `quant`s, as [the data
model](../data-model/README.md#the-intra-type-comparisons) and [the comparisons'
page](../runtime/comparison.md) say.

The inter-type operators:

* `a :==: b`: `true` if the two values are
  [equal](../data-model/README.md#equality), and `false` if not.
* `a :!=: b`: the opposite.
* `a :<: b`: `true` if `a` is before `b` in the
  [order](../data-model/README.md#order) of all values, and `false` if not.
* `a :<=: b`: `true` if `a` is before `b` or equal to it.
* `a :>: b`: `true` if `a` is after `b`.
* `a :>=: b`: `true` if `a` is after `b` or equal to it.
* `a :<=>: b` is the **trinary compare operator**, which says which of the three
  holds, as a symbol: `@"<"` if `a` is before `b`, `@"=="` if the two are equal,
  and `@">"` if `a` is after `b`.

The two operands may be any two values, of one type or of two. Values of
different types are not equal, and are ordered by the names of their types:
`1 :==: 1.` is `false`, and `1. :<: 1` is `true`, `float` being before `int`.
The comparisons' page says the rest of what they do.

The intra-type operators:

* `a == b`: `true` if the two values, which must be of one type, are [equal by
  the intra-type
  comparison](../data-model/README.md#the-intra-type-comparisons), and `false`
  if not.
* `a != b`: the opposite.
* `a < b`: `true` if `a` is before `b` in the [intra-type
  order](../data-model/README.md#the-intra-type-comparisons), and `false` if
  not.
* `a <= b`: `true` if `a` is before `b` or equal to it.
* `a > b`: `true` if `a` is after `b`.
* `a >= b`: `true` if `a` is after `b` or equal to it.
* `a <=> b` is the **quaternary compare operator**, which says which of four
  holds: `@"<"` if `a` is before `b`, `@"=="` if the two are equal, `@">"` if
  `a` is after `b`, and, if the two are unordered,
  [`void`](./evaluation.md#producing-void).

So `1 == 1` is `true`, `1 == 1.` is a runtime error, `[1] < [1, 2]` is `true`,
and `nan == nan` is `false`, where `nan :==: nan` is `true` (as is
`[nan] == [nan]`: inside an array, a `nan` compares as the inter-type
operators compare it). Two values of one type may be unordered, which only a
`nan`, alone or as a `quant`'s value, brings about: each of `<`, `<=`, `>`,
and `>=` is then `false`, and `<=>` produces `void`. Since a
comparison and a `??` together need parentheses (below), a default for the
unordered case is written `(a <=> b) ?? @unordered`.

What follows holds for all fourteen:

* An operator looks up no variable, so what a program binds has no bearing
  on what an operator does, and an operator adds no
  [variable](./evaluation.md#evaluation) to the expression it is in.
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
  [`const` declaration](./declarations.md#const-declarations) is a token of its
  own, so
  `const a = b == c` declares `a` as whether `b` and `c` are equal.
* A comparison is an expression like any other, wherever an expression is,
  as a [`void` wrangler](#the-void-wrangler) is.
* An operand which [produces `void`](./evaluation.md#producing-void) is a
  runtime error, the
  one for an argument of a call, which it is.

```
$ flan --eval '[1 :==: 1, 1 :==: 1., 1 :!=: 1., [1, "a"] :==: [1, "a"], nan :==: nan]'
[
  true,
  false,
  true,
  true,
  true
]

$ flan --eval 'const a = { b: [1, 2] }
=> [
  a[@b].length :==: 2,
  (a[@b][0] :==: 1) :!=: false,
  [1 :==: 1, 2:!=:2]
]'
[
  true,
  true,
  [
    true,
    false
  ]
]

$ flan --eval '[
  [1 :<: 2, 2 :<=: 2, 1 :>: 2, 1 :>=: 2],
  [1 :<=>: 2, 2 :<=>: 2, 3 :<=>: 2],
  "a" :<: "b",
  [1] :<: [1, 0],
  1. :<: 1,
  nan :<=>: nan,
  -0. :<=>: 0.
]'
[
  [
    true,
    true,
    false,
    false
  ],
  [
    @"<",
    @"==",
    @">"
  ],
  true,
  true,
  true,
  @"==",
  @"<"
]

$ fvi --no-read --write-format=compact '[1 == 1, 1 != 1, "a" == "b", nan == nan, nan != nan, -0. == 0.]
const yes = 1 == 1
yes'
[true,false,false,false,true,true]
true

$ flan --eval '[
  [1 < 2, 2 <= 2, 1 > 2, 1 >= 2],
  [1 <=> 2, 2 <=> 2, 3 <=> 2],
  "a" < "b",
  [1, 2] < [1, 3],
  nan < 1.,
  nan >= 1.,
  (nan <=> 1.) ?? @unordered,
  (1. <=> 2.) ?? @unordered
]'
[
  [
    true,
    true,
    false,
    false
  ],
  [
    @"<",
    @"==",
    @">"
  ],
  true,
  true,
  false,
  false,
  @unordered,
  @"<"
]

$ flan --eval '1 == 1.'
program:1:1-7: Cannot compare values of different types: `int`, `float`.

$ flan --eval '[[1] < [1, 2], [1, 2] == [], [nan] == [nan]]'
[
  true,
  false,
  true
]

$ flan --eval '#quant[m: 1] < #quant[s: 2]'
program:1:1-27: Cannot compare quants of different units: `m`, `s`.

$ flan --eval '1 :==: 2 :==: false'
program:1:10: Cannot chain comparison operators.

$ flan --eval 'iota().name ?? 1 :==: 1'
program:1:18: Cannot mix `??` with `:==:` without parentheses.

$ flan --eval '1 :==: [1][5]'
program:1:8-13: Index 5 out of range (length 1).
```

An error from the function, or from the second operand, names the call by
the operator and the second operand, which follow the first operand as an
argument list follows a function.

## Arithmetic operators

There are six **arithmetic operators**, each written between two expressions,
its operands, and each a call of the first operand's method for the operator
(see [desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object)):

* `a + b`: the sum.
* `a - b`: the difference.
* `a * b`: the product.
* `a / b`: the quotient. On two `int`s it is truncated toward
  zero, so `7 / 2` is `3` and `-7 / 2` is `-3`, and a divisor of zero is a
  runtime error.
* `a % b`: the remainder, as JS's `%` gives it, so it has the sign
  of `a`: `7 % 2` is `1`, `-7 % 2` is `-1`, and `7 % -2` is `1`. On two
  `int`s a divisor of zero is a runtime error, as for `/`.
* `a ** b`: `a` raised to the power `b`. On two `int`s, `0 ** 0` is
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
* An operand which [produces `void`](./evaluation.md#producing-void) is a
  runtime error, the
  one for an argument of a call, which it is.

```
$ flan --eval '[1 + 2, 5 - 7, 6 * 7, 7 / 2, -7 / 2, -7 % 2]'
[
  3,
  -2,
  42,
  3,
  -3,
  -1
]

$ flan --eval '[1 + 2 * 3, (1 + 2) * 3, 10 - 3 - 2, 1-1, 1 - -1]'
[
  7,
  9,
  5,
  0,
  2
]

$ flan --eval '1 / 0'
program:1:1-5: Division by zero.

$ flan --eval '1 + 2 == 3'
program:1:7: Cannot mix `+` with `==` without parentheses.
```

## Boolean operators

There are two **boolean operators**, `&&` (and) and `||` (or), each written
between two expressions, its operands. Unlike the other binary operators, they
are not calls: each is an [`if`](./blocks.md#if) (see
[desugaring](./desugaring.md#forms-defined-as-if)), so that the right operand is
evaluated only when it decides the result, and both operands must be `boolean`s:

* `a && b`: `true` if both are, without evaluating `b` if `a` is `false`.
* `a || b`: `true` if either is, without evaluating `b` if `a` is `true`.

So the result is always a `boolean`, and an operand of another type, on either
side, is the `if` test's error, located at that operand. Unlike
JavaScript's, the operators do not produce an operand's value: Flan has no
truthiness.

```
$ flan --eval '[true && false, (1 == 1) && (2 < 3), false || !false, false && ((1 / 0) == 1)]'
[
  false,
  true,
  true,
  false
]
$ flan --eval 'true && 5'
program:1:9: If test must be a value of type `boolean`; got `int`.
```

`&&` binds tighter than `||`, and each joins from the left: `a || b && c`
is `a || (b && c)`. The comparison operators and
[`instanceof`](#the-instance-test-operator-instanceof) bind tighter than
both, and may be their operands as they stand (see
[operator clusters](#operator-clusters)).

## The conditional operator

The **conditional operator** is written <code><i>test</i> ? <i>then</i> :
<i>else</i></code>. Like the boolean operators, it is not a call: it is an
[`if`](./blocks.md#if) (see [desugaring](./desugaring.md#forms-defined-as-if)),
so that only the part the test chooses is evaluated, and the test must be a
`boolean` (an operand of another type is the `if` test's error, located at the
test). Unlike the boolean operators, the result is whatever the chosen part
produces, a value of any type or `void`.

```
$ flan --eval '[true ? 1 : 2, false ? 1 : 2, false ? [][9] : @fine]'
[
  1,
  2,
  @fine
]
$ flan --eval '1 ? 2 : 3'
program:1:1: If test must be a value of type `boolean`; got `int`.
```

It binds loosest of all the operators: the test is a whole expression of any
operators (`(a + b) > c ? a : b`, and `a ?? b ? c : d` is `(a ?? b) ? c :
d`), and so are the other two parts, which makes conditionals join from the
right: `a ? b : c ? d : e` is `a ? b : (c ? d : e)`, and `a ? b ? c : d : e`
is `a ? (b ? c : d) : e`. As the operand of an operator, a conditional goes
in parentheses: `(a ? b : c) + 1`. A [keyword form](./blocks.md#keyword-forms)
is none
of its three parts except in parentheses.

`:` begins the tokens of the comparison operators that start with it
(`:<:`, `:==:`, and the like), and the longest token is read: write a space
after the `:` in `a ? b : <...>` should anything after it begin so. A `?`
after an operand is the conditional's when what follows it can begin an
operand, and otherwise the [presence test](#the--operator): `a ? b? : c`
is a conditional whose second part is `b?`, and `a? ? b : c` one whose
test is `a?`. As for
every operator, the line-break rule of
[top-level programs](./programs.md#top-level-programs) holds: in a list of
statements,
outside parentheses, a conditional is on one line.

## Bitwise operators

There are five **bitwise operators**, each written between two expressions, its
operands, and each, as an arithmetic operator is, a call of the first operand's
method for the operator:

* `a << b`: `a` shifted left by `b` bits, so `a` times two to the power `b`.
* `a >> b`: `a` shifted right by `b` bits, so the quotient by two to
  the power `b` rounded toward negative infinity (`-5 >> 1` is `-3`).
* `a & b`: the bitwise "and".
* `a ^ b`: the bitwise "exclusive or".
* `a | b`: the bitwise "or".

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
$ flan --eval '[12 & 10, 12 | 10, 12 ^ 10, 1 << 4, -5 >> 1, ~5]'
[
  8,
  14,
  6,
  16,
  -3,
  -6
]

$ flan --eval '1 & 2 == 2'
program:1:7: Cannot mix `&` with `==` without parentheses.
```

## The coercion operator `as`

The **coercion operator** `as`, written between two expressions as `x as C`,
converts a value to a [class](../runtime/class.md): `C` is a class (a `Class`
object), such as `Float` or `OutputStream`, which a program reaches through
[`core:base`](../runtime/imports.md). The data types' classes, and `Object`, are
in every program's [universal
prelude](../runtime/imports.md#the-universal-prelude), so a program names them
with no import (`x as Float`); another class, such as `OutputStream`, it
imports. A data type's class stands for its type: `x as Float` converts to a
`float`. It works by this protocol (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object) for the
call it is):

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

`as` and [`instanceof`](#the-instance-test-operator-instanceof), the
operators whose right operand is a class, are the class-operand cluster of
operators (see [operator clusters](#operator-clusters)). A chain of `as`
joins from the left (`x as Int as Float` is `(x as Int) as Float`). With an
operator of any other cluster, `as` needs parentheses, so `x as Int + 1` is
a syntax error, written `(x as Int) + 1`, as is `x as Boolean && y`; and
with `instanceof` too: `x as Int instanceof Value` is written
`(x as Int) instanceof Value`. A [prefix operator](#prefix-operators)'s
form as its left operand must be in parentheses: `-x as Float` would be
`(-x) as Float`. The word `as` is reserved, and is no operand.

```
$ flan --eval '[5 as Float, 4.0 as Int, 1.5 as Float, (2 as Float) / 4.0]'
[
  5.,
  4,
  1.5,
  0.5
]

$ flan --eval '1.5 as Int'
program:1:1-10: Cannot convert a `float` to `int`: it is not integral.

$ flan --eval '"5" as Int'
program:1:1-10: Cannot convert a value of type `string` to class `Int`.
```

### Spreads and `as`

A spread converts by `as`. An array literal's spread and an argument spread take
an `array` as it is, and convert a value of any other type to one, as
`value as Array` would; a record literal's spread and a keyword spread take a
`record` as it is, and convert anything else to one, as `value as Record` would
(see [desugaring](./desugaring.md#literals-with-expressions-in-them)). A value
which does not convert is the conversion's runtime error, located at the
spread's expression. The built-in conversions these use are:

* `string as Array`: the string's code points, each a one-code-point
  `string`, as `[i]` and `forEach` give them (a lone surrogate is one).
* `blob as Array`: the blob's bytes, each an `int`.
* `record as Array`: the record's properties, in key order, each a record
  <code>{ key: <i>symbol</i>, value: <i>value</i> }</code>.

And back, each exact, an element which does not fit (a hole included)
being a runtime error that says which and why:

* `array as String`: every element a one-code-point `string`, joined.
* `array as Blob`: every element an `int` from 0 through 255.
* `array as Record`: every element a record of exactly the two properties
  `key`, a `symbol`, and `value`, no two elements with the same key.

```
$ flan --eval '[..."a😀b", ...#0x[01ff]]'
[
  "a",
  "😀",
  "b",
  1,
  255
]

$ flan --eval '[...{ b: 2, a: 1 }]'
[
  {
    key: @a,
    value: 1
  },
  {
    key: @b,
    value: 2
  }
]

$ flan --eval '{ ...[{ key: @x, value: 1 }], y: 2 }'
{
  x: 1,
  y: 2
}

$ flan --eval '[..."abc"].map(fn (i, c) => (i == 1) ? "B" : c) as String'
"aBc"

$ flan --eval '[...5]'
program:1:5: Cannot convert a value of type `int` to class `Array`.
```

## The instance-test operator `instanceof`

The **instance-test operator** `instanceof`, written between two expressions as
`x instanceof C`, says whether a value is an instance of a
[class](../runtime/class.md): whether its class is `C` or a class under it, a
[`boolean`](../data-model/boolean.md). Every value has a class, so any value may
be tested: `1 instanceof Int`, `1 instanceof Value`, and `1 instanceof Any` are
`true`, and `1 instanceof Object` is `false`. The class answers the test (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object)). A `C`
which is not a class is a runtime error (``Cannot use `instanceof` with a value
of type `int`: it is not a class.``), located at `C`.

`instanceof` is of the class-operand cluster of operators, with
[`as`](#the-coercion-operator-as) (see
[operator clusters](#operator-clusters)). It does not chain:
`x instanceof C instanceof D` is a syntax error. With `as`, or with an
operator of another cluster, it needs parentheses, so
`x instanceof C == true` is a syntax error, written
`(x instanceof C) == true`, and `x as Int instanceof Value` is written
`(x as Int) instanceof Value`; but for `&&` and `||`, of which an
`instanceof` is an operand as it stands, as a comparison is:
`x instanceof C && y`. A [prefix operator](#prefix-operators)'s form as its
left operand must be in parentheses, as for a comparison:
`!x instanceof C` would be `(!x) instanceof C`, a test of a `boolean`,
where `!(x instanceof C)` is as likely meant. The word `instanceof` is
reserved, and is no operand.

```
$ flan --eval '[1 instanceof Int, 1 instanceof Value, 1 instanceof Object, stdout instanceof Object]'
[
  true,
  true,
  false,
  true
]

$ flan --eval '[1 instanceof Int && 1 == 1, (4.0 as Int) instanceof Int]'
[
  true,
  true
]

$ flan --eval '1 instanceof Int == true'
program:1:18: Cannot mix `instanceof` with `==` without parentheses.

$ flan --eval '!true instanceof Boolean'
program:1:7: Cannot mix `!` with `instanceof` without parentheses.

$ flan --eval '!true == false'
program:1:7: Cannot mix `!` with `==` without parentheses.
```

## Prefix operators

There are four **prefix operators**, each written before an expression, its
**operand**, and each a call of the operand's method for the operator (see
[desugaring](./desugaring.md#prefix-operators)). (The test of whether an
expression has a value is written after it; see [the `?`
operator](#the--operator).)

* `!a`: on a `boolean`, the logical "not" (see
  [`boolean`](../data-model/boolean.md#methods)).
* `~a`: on an `int`, the bitwise "not", the ones' complement (see
  [`int`](../data-model/int.md#methods)).
* `+a`: on an `int` or a `float`, the value itself (see
  [`int`](../data-model/int.md#methods) and
  [`float`](../data-model/float.md#methods)).
* `-a`: on an `int` or a `float`, the negation (see
  [`int`](../data-model/int.md#methods) and
  [`float`](../data-model/float.md#methods)).

No other type has any of these methods, so `!1`, `~true`, and `-"a"` are runtime
errors, of a method call of a method the receiver's type does not have, which
name the method, `op` and the operator. An object's
[class](./classes.md#getters-and-operators) may define any of the four, as it
may the binary operators' methods.

* The operand is what a binary operator takes as an operand: a variable, a
  literal, or a parenthesized expression, with the getter calls, method
  calls, bracket forms, and calls which follow it; or another prefix
  operator and its operand. So a prefix operator applies to what follows it
  up to a binary operator or the end of the expression: `!a.b` is `!(a.b)`,
  `~a[0]` is `~(a[0])`, and `!f(x)` is `!(f(x))`. One which applies to less
  of it is written with that in parentheses: `(!a).type`.
* A prefix operator is part of an operand, not a binary operator, and binds
  tighter than every binary operator. So in an expression, the getter calls,
  method calls, bracket forms, and calls apply first, then the prefix
  operators, from the one nearest its operand outward, and the binary
  operators last. A prefix operator belongs to no
  [cluster](#operator-clusters). One which applies to a comparison or a
  `void` wrangler takes it in parentheses: `!(a == b)`, `!(a ?? b)`.
* A prefix operator's form as the left operand of a comparison (`==`, `<`,
  `:==:`, and the rest), of `as` or `instanceof`, or of `??` is a syntax error,
  since it reads as what it may well not be: `!a == b` would be
  `(!a) == b`, `-x as Float` `(-x) as Float`, and `!a ?? b` `(!a) ?? b`,
  whose alternative is never used. It is written with parentheses for the
  meaning wanted: `!(a == b)` or `(!a) == b`. Beside an arithmetic, bitwise,
  or boolean operator, the form stands as it is (`-a + b`, `~a & b`, `!a &&
  b`), and so it does as a right operand (`a == -b`, `a ?? !b`). A number's
  sign is no prefix operator (below), so `-1 < 2` is a comparison of `-1`.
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
* An operand which [produces `void`](./evaluation.md#producing-void) is a
  runtime error, the
  one for the receiver of a method call, which it is.

```
$ flan --eval '[!true, !false, [~0, ~5, ~-1, ~~5]]'
[
  false,
  true,
  [
    -1,
    -6,
    0,
    5
  ]
]

$ flan --eval '[-1, - 1, --1, +1, -+1, -~1, -.5, - 0., -infinity, +infinity]'
[
  -1,
  -1,
  1,
  1,
  -1,
  2,
  -0.5,
  -0.,
  -infinity,
  infinity
]

$ flan --eval 'const x = 5; => [[-x, +x, - -x, -[x][0]], -1 .type]'
[
  [
    -5,
    5,
    5,
    -5
  ],
  @int
]

$ fvi '-it.type' <<<'5'
stdin: program:1:1-8: Cannot call `."op -"()` on a value of type `symbol`.

$ flan --eval '[(!true) == false, ~[1, 2].length, !(1 == 2), !(iota().name ?? false)]'
[
  true,
  -3,
  true,
  true
]

$ flan --eval '!1'
program:1:1-2: Cannot call `."op !"()` on a value of type `int`.

$ flan --eval '!iota().name'
program:1:1-12: Cannot use an expression which produces `void` as the receiver of a method call.

$ flan --eval '!iota().name ?? true'
program:1:14: Cannot mix `!` with `??` without parentheses.
```

## Operator clusters

The binary operators come in **clusters**: `??` (the
[`void` wrangler](#the-void-wrangler)); the
[comparison](#comparison-operators) and [boolean](#boolean-operators)
operators; the [arithmetic](#arithmetic-operators) operators; the
[bitwise](#bitwise-operators) operators; and the **class-operand**
operators, those whose right operand is a class, the
[coercion operator](#the-coercion-operator-as) `as` and the
[instance-test operator](#the-instance-test-operator-instanceof)
`instanceof`. Outside parentheses, the binary operators of an expression
are of one cluster; an expression with operators of two is a syntax error,
which parentheses resolve. The one combination allowed is a comparison or
an `instanceof` as an operand of `&&` or `||`: the comparison and boolean
operators are one cluster, and an `instanceof`, a test whose result is a
`boolean` as a comparison's is, is allowed there too. Within the
class-operand cluster, `as` chains, and `instanceof` stands alone:
`x as Int instanceof Value` is a syntax error, written
`(x as Int) instanceof Value`. The
[conditional operator](#the-conditional-operator) is in no cluster: it binds
loosest of all, so that each of its three parts may be an expression of any
cluster's operators, and it is an operand of an operator only in
parentheses. Within a cluster, from the tightest-binding:

| Cluster | Operators, tightest first | Joining |
|:--------|:--------------------------|:--------|
| arithmetic | `**`; then `*`, `/`, `%`; then `+`, `-` | `**` from the right; the others from the left |
| bitwise | `<<`, `>>`; then `&`; then `^`; then `|` | from the left |
| class-operand | `as` or `instanceof`, not both | `as` from the left; `instanceof` does not chain |
| comparison and boolean | the comparison operators (and `instanceof`, as an operand); then `&&`; then `||` | comparisons do not chain; `&&` and `||` from the left |
| `void` wrangler | `??` | a chain of any length |

A prefix operator (`!`, `~`, `+`, `-`), or a presence test (`a?`), is in no
cluster: it binds tighter than every binary operator, and stands beside any
of them but `??` (see [prefix operators](#prefix-operators) and
[the `?` operator](#the--operator)).

## Errors

The syntax errors of operators, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot mix `<operator>` with `<operator>` without parentheses.`` -- An
  expression with binary operators of two
  [clusters](#operator-clusters), or with both `as` and
  `instanceof`, and no parentheses to say which operands each takes: `??`
  and a [comparison operator](#comparison-operators), in
  either order (`a ?? b :==: c`, `a :==: b ?? c`); the
  [coercion operator](#the-coercion-operator-as) `as` and any
  other (`x as Int + 1`, `x as Int instanceof Value`); or the
  [instance-test operator](#the-instance-test-operator-instanceof)
  `instanceof` and any other but `&&` and `||` (`x instanceof C == true`,
  `a == b instanceof C`). The operators are named in the order
  written. Located at the second. Also a
  [prefix operator](#prefix-operators)'s form as the left
  operand of a comparison, of `as` or `instanceof`, or of `??` (`!a == b`,
  `-x as Float`, `!a ?? b`), which is written with parentheses for the
  meaning wanted
  (`!(a == b)` or `(!a) == b`), and a
  [presence test](#the--operator) directly before a `??` (`a?
  ?? b`). Located at the operator after the form.
* ``Cannot use `<operator>` in an operand marked with `?` without
  parentheses.`` -- A binary operator, or a conditional's `?`, in an operand
  marked with a prefix `?`: an
  [optional argument, element, or entry](./expressions.md#expressions), or a
  [marked result or statement](./evaluation.md#producing-void) (`=> ?x`,
  `return ?x`, `?x`), which is one operand, so that what the `?` applies to
  is plain (`f(?a + 1)`, `=> ?a ?? b`). It is written `f(?(a + 1))`,
  `=> ?(a ?? b)`. Located at the operator.
* ``Cannot use `<token>` after a `?` test without parentheses.`` -- A `.`,
  `[`, or `(` directly after a [presence test](#the--operator)
  (`x?.y`, `x?[0]`, `x?(1)`), which ends its operand: `x?.y` would call `y`
  on the test's `boolean`. It is written `(x?).y`. A `[` or `(` after a `?`
  begins a conditional's second part, so for those the error is reported
  when the conditional's `:` is missing. Located at the `.`, `[`, or `(`.
* ``Cannot use a signed operand as the base of `**` without parentheses.``
  -- A base of the [arithmetic operator](#arithmetic-operators)
  `**` (its first operand) which begins with a sign or a
  [prefix operator](#prefix-operators), outside parentheses:
  `-2 ** 2`, `+2 ** 2`, `-a ** 2`, `2 ** -a ** 2`. `-2 ** 2` reads as the
  negation of `2 ** 2`, but would be `(-2) ** 2`; it is written
  `(-2) ** 2` or `-(2 ** 2)`. Located at the `**`.
* `Cannot chain comparison operators.` -- A second
  [comparison operator](#comparison-operators) after the two
  operands of a first (`a :==: b :==: c`, `a < b < c`): a comparison
  has two operands, and one which is itself a comparison is written in
  parentheses. Located at the second operator.
* ``Cannot chain `instanceof`.`` -- A second
  [`instanceof`](#the-instance-test-operator-instanceof) after
  the two operands of a first (`x instanceof C instanceof D`): one whose
  left operand is itself a test is written with it in parentheses. Located
  at the second `instanceof`.
