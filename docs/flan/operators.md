Operators
=========

## The `void` wrangler

`a ?? b` is a **`void` wrangler**: it gives a program a value where an
expression may [produce none](./evaluation.md#producing-void). `a` is evaluated
first. If it
produces a value, that value is the result, and `b` is not evaluated.
Otherwise the result is what `b` produces, which may itself be `void`. The
expression after the `??` is the **alternative**. The spelling is JavaScript's,
whose `??` is about `null` and `undefined` (see the
[references](./README.md#references)).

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
  `[void ?? 1]` is `[1]` and `{ a: void ?? 1 }` is `{ a: 1 }`.

```console
$ flan
> stdout.iota.name ?? "(unnamed)"
"stdout"
> const i = intrinsics.iota()
> i.name ?? "(unnamed)"
"(unnamed)"
> null ?? 1
null
> i.name ?? i.name ?? 3
3
> (i.name ?? [1, 2]).length
2
> "a" ?? stdout.printStr("not printed\n")
"a"
> i.name ?? [1][@x]
(entry #8):1:11-17: Index must be an `Int`; got a value of class `Symbol`.
```

A `void` wrangler's result does not say which operand it came from: when the
first operand may produce a value equal to the alternative, the result is the
same either way. A program which needs to know whether there was a value uses an
alternative that no result can be equal to. An
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) is such a thing,
being equal only to itself: the program makes one, keeps it with a [`const`
declaration](./declarations.md#const-declarations), gives it as the alternative,
and then asks whether the result is equal to it, with the [comparison
operator](#comparison-operators) `:==:`.

```console
$ flan
> const none = intrinsics.iota()
> const found = intrinsics.iota().name ?? none
> found :==: none
true
> const other = stdout.iota.name ?? none
> other :==: none
false
```

## The `?` operator

`a?`, "has a value", is the **presence test**, written after its operand,
which tells whether the operand produces a value: it evaluates `a`, fully,
and its result is `true` if `a` produced a value, or `false` if it
produced [none](./evaluation.md#producing-void), the value itself being
discarded. It is for where a [`void` wrangler](#the-void-wrangler) would not do,
as when a function needs to know whether an optional argument was given, and not
only its value (`if (x?) { ... }`). This `?` comes after what it tests. A `?`
_before_ a name or a guard marks what may be `void`, as an [optional
argument](./functions.md#functions) (`fn (?x)`, `fn (x :: ?Int)`) is.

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

```console
$ flan
> 1?
true
> (void)?
false
> stdout.printStr("printed\n")?
printed
false
> (void?)?
true
> fn f(?x) { if (x?) { return x }; return @none }
> f(1)
1
> f()
@none
```

## Comparison operators

There are fourteen **comparison operators**, in two groups of seven, each
written between two expressions, its operands (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object) for the
call each is):

* The **inter-type** operators, `:==:`, `:!=:`, `:<:`, `:<=:`, `:>:`, `:>=:`,
  and `:<=>:` (the trinary compare), each written between two colons, compare
  any two values.
* The **intra-type** operators, `==`, `!=`, `<`, `<=`, `>`, `>=`, and `<=>` (the
  quaternary compare), compare two values of one type. Two of different types
  are an error. `<=>` is spelled as Perl's is (see the
  [references](./README.md#references)).

So `1 :==: 1.0` is `false`, and `1 == 1.0` is a runtime error. The page on
[comparing values](./comparing.md) specifies the result of each operator. The
rest of this section is on how they are written.

The [instance-test operator](#the-instance-test-operator-instanceof)
`instanceof` is a comparison operator too, for the syntax: a fifteenth,
of neither group. What follows holds for all fifteen:

* An operator looks up no variable, so what a program binds has no bearing
  on what an operator does, and an operator adds no
  [variable](./evaluation.md#evaluation) to the expression it is in.
* The comparison operators are one cluster of operators, those of both
  groups, the trinary and quaternary compare operators, and `instanceof`
  among them, and they do not chain: an expression has at most one of them
  outside parentheses, so `a :==: b :==: c`, `a :<: b :<: c`,
  `a :<=>: b :==: c`, `a == b :==: c`, `a < b < c`, and
  `x instanceof C == true` are syntax errors, and `(a :==: b) :!=: c` says
  which comparison is an operand of the other.
* A comparison may be an operand of a
  [boolean operator](#boolean-operators) as it stands, binding tighter:
  `a == b && c < d`. With an operator of any other cluster, such as `??`,
  the operator of the [`void` wrangler](#the-void-wrangler), it needs
  parentheses (see [operator clusters](#operator-clusters)).
* A getter call, a method call, a bracket form, or a call applies to the
  operand it follows, and binds tighter than a comparison operator:
  `a.b :==: c[0]` is `(a.b) :==: (c[0])`. One which applies to the result
  follows the comparison in parentheses: `(a :==: b).class`.
* Each operator is one token, with nothing between its characters; the
  whitespace around it is optional, so `a:==:b` is `a :==: b`,
  `a:<=>:b` is `a :<=>: b`, `a==b` is `a == b`, and `a<b` is `a < b`. The
  `=` of a
  [`const` declaration](./declarations.md#const-declarations) is a token of its
  own, so
  `const a = b == c` declares `a` as whether `b` and `c` are equal.
* A comparison is an expression like any other, wherever an expression is,
  as a [`void` wrangler](#the-void-wrangler) is.
* An operand is an argument of a call, so one which [produces
  `void`](./evaluation.md#producing-void) is a runtime error.

```console
$ flan
> 1:==:1
true
> const a = { b: [1, 2] }
> a[@b].length :==: 2
true
> (a[@b][0] :==: 1) :!=: false
true
> const yes = 1 == 1
> yes
true
> 1 :==: 2 :==: false
(entry #7):1:10: Cannot chain comparison operators.
> intrinsics.iota().name ?? 1 :==: 1
(entry #8):1:29: Cannot mix `??` with `:==:` without parentheses.
> 1 :==: [1][@x]
(entry #9):1:8-14: Index must be an `Int`; got a value of class `Symbol`.
```

An error in the comparison is located at the whole comparison. An error in the
evaluation of an operand is located where it arises, as in any expression.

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

`int` and `float` have the methods (see the classes
[`Int`](../../src/flan-system/skeletons/core/base/Int.flan#operators) and
[`Float`](../../src/flan-system/skeletons/core/base/Float.flan#operators)), and
`char` has those of `+` and `-` (see
[`Char`](../../src/flan-system/skeletons/core/base/Char.flan#operators)), which
count along the code points: `#char("a") + 1` is `#char("b")`, and
`#char("c") - #char("a")` is `2`. Except where an `int` is added to a `char` or
subtracted from one, the two operands must be of the same class. An `int` with a
`float`, or either of those with a value of another class, is a runtime error
(``Cannot add a value of class `Int` and one of class `Float`.``). If the class
of the first operand does not have the method, that is the runtime error of any
call of a method which a class does not have. On `int`s, a result too large is a
runtime error, as a literal too large is a syntax error (see
[limits](../limits.md)). On `float`s, the operators follow IEEE 754, as JS's do,
so nothing is an error: dividing by zero gives an infinity or `nan` (and a
remainder by zero, `nan`), a result too large gives an infinity, `-0.0` is kept,
and `**` takes any exponent (`2.0 ** -1.0` is `0.5`). Each result is exact, the
one `float` its rule defines, a power's included (see [exact
results](../../src/flan-system/skeletons/core/base/Float.flan#exact-results)).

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
  followed by `/` or `*` is not an operator: `a // b` is `a` and a comment.
* An arithmetic expression is an expression like any other, wherever an
  expression is.
* An operand is an argument of a call, so one which [produces
  `void`](./evaluation.md#producing-void) is a runtime error.

```console
$ flan
> 1 + 2
3
> 5 - 7
-2
> 6 * 7
42
> 7 / 2
3
> -7 / 2
-3
> -7 % 2
-1
> 1 + 2 * 3
7
> (1 + 2) * 3
9
> 10 - 3 - 2
5
> 1-1
0
> 1 - -1
2
> 1 / 0
(entry #12):1:1-5: Division by zero.
> 1 + 2 == 3
(entry #13):1:7: Cannot mix `+` with `==` without parentheses.
```

## Boolean operators

There are two **boolean operators**, `&&` (and) and `||` (or), each written
between two expressions, its operands. Unlike the other binary operators, they
are not calls: each is an [`if`](./blocks.md#if) (see
[desugaring](./desugaring.md#forms-defined-as-if)), so that the right operand is
evaluated only when it decides the result, and both operands must be `boolean`s:

* `a && b`: `true` if both are, without evaluating `b` if `a` is `false`.
* `a || b`: `true` if either is, without evaluating `b` if `a` is `true`.

So the result is always a `boolean`, and an operand of another class, on either
side, is the `if` test's error, located at that operand. Unlike
JavaScript's, the operators do not produce an operand's value: Flan has no
[truthiness](./differences-from-javascript.md#no-truthiness).

```console
$ flan
> true && false
false
> (1 == 1) && (2 < 3)
true
> false || !false
true
> false && ((1 / 0) == 1)
false
> true && 5
(entry #5):1:9: A test must be a `Boolean`; got a value of class `Int`.
```

`&&` binds tighter than `||`, and each joins from the left: `a || b && c`
is `a || (b && c)`. The comparison operators, `instanceof` among them, bind
tighter than both, and may be their operands as they stand (see
[operator clusters](#operator-clusters)).

## The conditional operator

The **conditional operator** is written <code><i>test</i> ? <i>then</i> :
<i>else</i></code>. Like the boolean operators, it is not a call: it is an
[`if`](./blocks.md#if) (see [desugaring](./desugaring.md#forms-defined-as-if)),
so that only the part the test chooses is evaluated, and the test must be a
`boolean` (an operand of another class is the `if` test's error, located at the
test). Unlike the boolean operators, the result is whatever the chosen part
produces, a value of any type or `void`.

```console
$ flan
> true ? 1 : 2
1
> false ? 1 : 2
2
> false ? [][9] : @fine
@fine
> 1 ? 2 : 3
(entry #4):1:1: A test must be a `Boolean`; got a value of class `Int`.
```

It binds loosest of all the operators: the test is a whole expression of any
operators (`(a + b) > c ? a : b`, and `a ?? b ? c : d` is `(a ?? b) ? c :
d`), and so are the other two parts, which makes conditionals join from the
right: `a ? b : c ? d : e` is `a ? b : (c ? d : e)`, and `a ? b ? c : d : e`
is `a ? (b ? c : d) : e`. As the operand of an operator, a conditional goes
in parentheses: `(a ? b : c) + 1`. A [keyword form](./blocks.md#keyword-forms)
can't be any of its three parts except in parentheses.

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

`int` has the methods (see the class
[`Int`](../../src/flan-system/skeletons/core/base/Int.flan#operators)), and
they work as JS's on `bigint`s do: an `int` is read as an unbounded two's
complement, so `-8 & 7` is `0` and `-1 ^ 5` is `-6`; a negative amount shifts
the other way (`1 << -1` is `0`). There is no `>>>`, which has no meaning on
numbers with no fixed width. A second operand of another class is a runtime
error (``Cannot bitwise-and a value of class `Int` and one of class
`Float`.``, and "shift", "bitwise-or", and "bitwise-xor" likewise), and a left
shift whose result would be too large is the runtime error for an `int` too
large, before anything is computed. The prefix operator `~`, the bitwise "not", is a [prefix
operator](#prefix-operators).

`<<` and `>>` bind tightest, then `&`, then `^`, then `|`, as in JS, and
operators of one level join from the left: `1 | 2 ^ 3 & 4 << 1` is
`1 | (2 ^ (3 & (4 << 1)))`. The five are one cluster of operators (see
[operator clusters](#operator-clusters)), so JS's surprise `a & b == c`
(which is `a & (b == c)` there) is a syntax error, written `(a & b) == c`.
Each operator is one token, the longest that matches: `a&&b` is `&&`, and
`a<<b` is `<<`.

```console
$ flan
> 12 & 10
8
> 12 | 10
14
> 12 ^ 10
6
> 1 << 4
16
> -5 >> 1
-3
> ~5
-6
> 1 & 2 == 2
(entry #7):1:7: Cannot mix `&` with `==` without parentheses.
```

## The coercion operator `as`

The **coercion operator** `as`, written between two expressions as `x as C`,
converts a value to a
[class](../../src/flan-system/skeletons/core/base/Class.flan): `C` is a class (a
`Class` object), such as `Float` or `OutputStream`, which a program reaches
through [`core:base`](./imports.md). The data types' classes,
and `Object`, are in every program's [universal
prelude](./imports.md#the-universal-prelude), so a program names
them with no import (`x as Float`); another class, such as `OutputStream`, it
imports. A data type's class stands for its type: `x as Float` converts to a
`float`. It works by this protocol (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object) for the
call it is):

1. A value which is already an instance of `C` (of it or a class under it)
   is the result itself: `5 as Int` is `5`.
2. Otherwise the value's own side converts it: we call its method `op as`
   with `C`. A result other than `void` is the converted value, and `void` means
   that this side has no conversion.
3. Otherwise the target's side converts it: we call the class's method
   `op as from` with the value. Again, `void` means that it has no conversion.
4. If neither side has a conversion, it is a runtime error naming both
   (``Cannot convert a value of class `String` to class `Int`.``).

Every value has the method `op as` (see [universal
methods](../../src/flan-system/skeletons/core/base/Any.flan)), and every class
the method `op as from` (see
[classes](../../src/flan-system/skeletons/core/base/Class.flan)), each of which
produces `void` unless a data type's class, or a [class a program
defines](./classes.md#getters-and-operators), has its own. So either side can
always be called, and one without a conversion leaves it to the other. If the
value's side makes the conversion, the target's side is not called.

`C` may also be a [forwarder](./vats.md#what-crosses) for a class of another
vat. Then both of the methods which we call on `C` are cross-vat calls to its
class: `op instanceof from`, for whether a value is an instance (in the first
step, and in the check of a converted value), and `op as from`, for the target's
side. Likewise, for a forwarded value, `op as` is a cross-vat call to its
object.

A converted value which is not an instance of `C` is a runtime error, as is a
`C` which is neither a class nor a forwarder (``The target of an `as` must be a
class; got a value of class `Symbol`.``, for `x as @float`). A side which has a
conversion, but cannot make it for this value, throws an error of its own, which
states why. The built-in conversions are:

* Between `int` and `float`, both exact: a `float` converts to an `int` only if
  it is finite and integral (so a lossy conversion is spelled out, as
  `x.round() as Int`), and an `int` converts to a `float` only if a `float`
  holds it exactly (see the
  [`int`](../../src/flan-system/skeletons/core/base/Int.flan) and
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan) pages).
* Between `string` and `symbol`: a `string` converts to the `symbol` whose
  string it is, whatever is in it, and a `symbol` to its string. So either one,
  converted to the other and back, is equal to what it was. A `string` which is
  longer than a symbol's may be does not convert (see the
  [`string`](../../src/flan-system/skeletons/core/base/String.flan#coercion-operator-x-as-c)
  and [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan) pages).
* Between `char` and each of `int`, `string`, and `symbol`: a `char` converts to
  the number of its code point, and to the `string` or the `symbol` of just that
  code point. An `int` which is not a code point, and a `string` or a `symbol`
  which is not one code point, do not convert back (see the
  [`char`](../../src/flan-system/skeletons/core/base/Char.flan) page).
* Between arrays and the types whose elements or entries an array can hold (see
  [spreads and `as`](#spreads-and-as)).

Converting between a number and the text of its digits is not coercion, and `as`
does not do it.

Checking is not coercion either. `x as Int` converts `x`, and its result may be
another value than `x`. A [guard check](./guards.md#guard-checks), `x :: Int`,
only checks: its result is always `x` itself, or an error.

`as` is a cluster of operators of its own (see
[operator clusters](#operator-clusters)). A chain of `as` joins from the
left (`x as Int as Float` is `(x as Int) as Float`). With an operator of
any other cluster, `as` needs parentheses, so `x as Int + 1` is a syntax
error, written `(x as Int) + 1`, as are `x as Boolean && y` and
`x as Int instanceof Value`, written `(x as Int) instanceof Value`. A [prefix operator](#prefix-operators)'s
form as its left operand must be in parentheses: `-x as Float` would be
`(-x) as Float`. The word `as` is reserved, and is not an operand.

```console
$ flan
> 5 as Float
5.0
> 4.0 as Int
4
> 1.5 as Float
1.5
> (2 as Float) / 4.0
0.5
> 1.5 as Int
(entry #5):1:1-10: Cannot convert a value of class `Float` to class `Int`: `1.5` is not integral.
> "5" as Int
(entry #6):1:1-10: Cannot convert a value of class `String` to class `Int`.
> "foo" as Symbol
@foo
> @foo as String
"foo"
> #char("a") as Int
97
```

### Spreads and `as`

A spread converts by `as`. An array literal's spread and an argument spread take
an `array` as it is, and convert a value of any other class to one, as
`value as Array` would; a record literal's spread and a keyword spread take a
`record` as it is, and convert anything else to one, as `value as Record` would
(see [desugaring](./desugaring.md#literals-with-expressions-in-them)). A value
which does not convert is the conversion's runtime error, located at the
spread's expression.

The form
[`#char(x)`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax)
converts by `as` too, as `x as Char` would.

The built-in conversions which the spreads use are:

* `string as Array`: the string's code points, each a `char`, as `[i]` and
  `forEach` give them (a surrogate is one).
* `blob as Array`: the blob's bytes, each an `int`.
* `record as Array`: the record's properties, in key order, each a record
  <code>{ key: <i>symbol</i>, value: <i>value</i> }</code>.

And back, each exact, an element which does not fit (a hole included)
being a runtime error that says which and why:

* `array as String`: every element a `char`, joined, each staying a code point
  of its own (see [split surrogate
  pairs](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs)).
* `array as Blob`: every element an `int` from 0 through 255.
* `array as Record`: every element a record of exactly the two properties
  `key`, a `symbol`, and `value`, no two elements with the same key.

```console
$ flan
> [..."a😀b", ...#0x[01ff]]
[
  #char("a"),
  #char("😀"),
  #char("b"),
  1,
  255
]
> [...{ b: 2, a: 1 }]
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
> { ...[{ key: @x, value: 1 }], y: 2 }
{
  x: 1,
  y: 2
}
> [..."abc"].map(fn (i, c) => (i == 1) ? #char("B") : c) as String
"aBc"
> [...5]
(entry #5):1:5: Cannot convert a value of class `Int` to class `Array`.
```

## The instance-test operator `instanceof`

The **instance-test operator** `instanceof`, written between two expressions as
`x instanceof C`, says whether a value is an instance of a
[class](../../src/flan-system/skeletons/core/base/Class.flan): whether its class
is `C` or a class under it, a
[`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan). Every value
has a class, so any value may be tested: `1 instanceof Int`, `1 instanceof
Value`, and `1 instanceof Any` are `true`, and `1 instanceof Object` is `false`.
The test is a call of `C`'s method `op instanceof from` (see
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object)). For a
[forwarder](./vats.md#what-crosses) for a class of another vat, that is a
cross-vat call to the class. A `C` which is neither is a runtime error
(``Cannot use `instanceof` with a value of class `Int`: it is not a class.``).

`instanceof` is a [comparison operator](#comparison-operators), for the
syntax, and is written as one is: it does not chain, so
`x instanceof C instanceof D` and `x instanceof C == true` are syntax
errors, the second written `(x instanceof C) == true`; it may be an operand
of `&&` and `||` as it stands (`x instanceof C && y`); and with an operator
of another cluster, `as` among them, it needs parentheses
(`(x as Int) instanceof Value`). A [prefix operator](#prefix-operators)'s
form as its left operand must be in parentheses: `!x instanceof C` would be
`(!x) instanceof C`, a test of a `boolean`, where `!(x instanceof C)` is as
likely meant. The word `instanceof` is reserved, and is not an operand.

```console
$ flan
> 1 instanceof Int
true
> 1 instanceof Value
true
> 1 instanceof Object
false
> stdout instanceof Object
true
> 1 instanceof Int && 1 == 1
true
> (4.0 as Int) instanceof Int
true
> 1 instanceof Int == true
(entry #7):1:18: Cannot chain comparison operators.
> !true instanceof Boolean
(entry #8):1:7: Cannot mix `!` with `instanceof` without parentheses.
> !true == false
(entry #9):1:7: Cannot mix `!` with `==` without parentheses.
```

## Prefix operators

There are four **prefix operators**, each written before an expression, its
**operand**, and each a call of the operand's method for the operator (see
[desugaring](./desugaring.md#prefix-operators)). (The test of whether an
expression has a value is written after it; see [the `?`
operator](#the--operator).)

* `!a`: on a `boolean`, the logical "not" (see
  [`Boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan#logical-not-operator-x)).
* `~a`: on an `int`, the bitwise "not", the ones' complement (see
  [`Int`](../../src/flan-system/skeletons/core/base/Int.flan#bitwise-not-operator-x)).
* `+a`: on an `int` or a `float`, the value itself (see
  [`Int`](../../src/flan-system/skeletons/core/base/Int.flan#plus-operators-x-and-x--y)
  and
  [`Float`](../../src/flan-system/skeletons/core/base/Float.flan#plus-operators-x-and-x--y)).
* `-a`: on an `int` or a `float`, the negation (see
  [`Int`](../../src/flan-system/skeletons/core/base/Int.flan#minus-operators--x-and-x---y)
  and
  [`Float`](../../src/flan-system/skeletons/core/base/Float.flan#minus-operators--x-and-x---y)).

No other class has any of these methods, so `!1`, `~true`, and `-"a"` are
runtime errors, of a method call of a method the receiver's class does not have,
which name the method, `op` and the operator. The exception is `char`, whose
`op +` and `op -` are only for the binary operators, and need an argument. So
`-#char("a")` is the runtime error of a call with too few arguments. An object's
[class](./classes.md#getters-and-operators) may define any of the four, as it
may the binary operators' methods.

* The operand is what a binary operator takes as an operand: a variable, a
  literal, or a parenthesized expression, with the getter calls, method
  calls, bracket forms, and calls which follow it; or another prefix
  operator and its operand. So a prefix operator applies to what follows it
  up to a binary operator or the end of the expression: `!a.b` is `!(a.b)`,
  `~a[0]` is `~(a[0])`, and `!f(x)` is `!(f(x))`. One which applies to less
  of it is written with that in parentheses: `(!a).class`.
* A prefix operator is part of an operand, not a binary operator, and binds
  tighter than every binary operator. So in an expression, the getter calls,
  method calls, bracket forms, and calls apply first, then the prefix
  operators, from the one nearest its operand outward, and the binary
  operators last. A prefix operator belongs to no
  [cluster](#operator-clusters). One which applies to a comparison or a
  `void` wrangler takes it in parentheses: `!(a == b)`, `!(a ?? b)`.
* A prefix operator's form as the left operand of a comparison (`==`, `<`,
  `:==:`, and the rest), of `as` or `instanceof`, or of `??` is a syntax error,
  since a reader could easily take it for something else: `!a == b` would be
  `(!a) == b`, `-x as Float` `(-x) as Float`, and `!a ?? b` `(!a) ?? b`,
  whose alternative is never used. It is written with parentheses for the
  meaning wanted: `!(a == b)` or `(!a) == b`. Beside an arithmetic, bitwise,
  or boolean operator, the form stands as it is (`-a + b`, `~a & b`, `!a &&
  b`), and so it does as a right operand (`a == -b`, `a ?? !b`). A number's
  sign is not a prefix operator (below), so `-1 < 2` is a comparison of `-1`.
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
* A `+` or `-` directly before a number (before a digit or the word
  `infinity` or `nan`), where no operand comes before it, is the
  number's sign, part of its token as in FVAL1, and any other `+` or `-` not
  after an operand is a prefix operator. So `-1`,
  `+1.5`, `-0.5`, and `-infinity` are literals (`+1` is the `int` `1`), and
  `-nan` is an invalid number, as in FVAL1 (see
  [`int`](../../src/flan-system/skeletons/core/base/Int.flan#fval1-syntax)
  and
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax)).
  The `-` of `- 1`, `-x`, and `-(1)` is the operator, and so is the first `-` of
  `--1` and of `- -1`, applied to the literal `-1`, as `~` is in `~-1`. The sign
  and the operator make the same value (`- 1` is `-1`), but differ in what
  follows them: in `-1.class.name`, the getter calls apply to the literal `-1`,
  and give `@Int`, while in `-x.class.name` the operator applies to
  `x.class.name`, a `symbol`, which has no `op -`.
* A prefix operator's form is an expression like any other, wherever an
  expression is, as a [`void` wrangler](#the-void-wrangler) is.
* The operand is the receiver of a method call, so one which [produces
  `void`](./evaluation.md#producing-void) is a runtime error.

```console
$ flan
> !true
false
> !false
true
> ~0
-1
> ~5
-6
> ~-1
0
> ~~5
5
> !1
(entry #7):1:1-2: Cannot call `."op !"()` on a value of class `Int`.

$ flan
> -1
-1
> - 1
-1
> --1
1
> +1
1
> -+1
-1
> -~1
2
> -0.5
-0.5
> - 0.0
-0.0
> -infinity
-infinity
> +infinity
infinity

$ flan
> const x = 5
> -x
-5
> +x
5
> - -x
5
> -[x][0]
-5
> -1 .class.name
@Int
> -x.class.name
(entry #7):1:1-13: Cannot call `."op -"()` on a value of class `Symbol`.
> ~[1, 2].length
-3

$ flan
> (!true) == false
true
> !(1 == 2)
true
> const i = intrinsics.iota()
> !(i.name ?? false)
true
> !i.name
(entry #5):1:1-7: Cannot use an expression which produces `void` as the receiver of a method call.
> !i.name ?? true
(entry #6):1:9: Cannot mix `!` with `??` without parentheses.
```

## Operator clusters

The binary operators come in **clusters**: `??` (the
[`void` wrangler](#the-void-wrangler)); the
[comparison](#comparison-operators) and [boolean](#boolean-operators)
operators; the [arithmetic](#arithmetic-operators) operators; the
[bitwise](#bitwise-operators) operators; and the
[coercion operator](#the-coercion-operator-as) `as`. The
[instance-test operator](#the-instance-test-operator-instanceof)
`instanceof` is one of the comparison operators. Outside parentheses, the
binary operators of an expression are of one cluster; an expression with
operators of two is a syntax error, which parentheses resolve. The one
combination allowed is a comparison as an operand of `&&` or `||`: the
comparison and boolean operators are one cluster. The
[conditional operator](#the-conditional-operator) is not in any cluster: it
binds loosest of all, so that each of its three parts may be an expression of
any cluster's operators, and it is an operand of an operator only in
parentheses. Within a cluster, from the tightest-binding:

| Cluster | Operators, tightest first | Joining |
|:--------|:--------------------------|:--------|
| arithmetic | `**`; then `*`, `/`, `%`; then `+`, `-` | `**` from the right; the others from the left |
| bitwise | `<<`, `>>`; then `&`; then `^`; then `\|` | from the left |
| coercion | `as` | from the left |
| comparison and boolean | the comparison operators, `instanceof` among them; then `&&`; then `\|\|` | comparisons do not chain; `&&` and `\|\|` from the left |
| `void` wrangler | `??` | a chain of any length |

A prefix operator (`!`, `~`, `+`, `-`), or a presence test (`a?`), is not in any
cluster: it binds tighter than every binary operator, and may be an operand of
any of them, with these exceptions, which need parentheses. A prefix operator's
form can't be the left operand of a comparison, `instanceof` among them, or of
`as`, `**`, or `??` (see [prefix operators](#prefix-operators) and [arithmetic
operators](#arithmetic-operators)). A presence test can't be the left operand of
`??` (see [the `?` operator](#the--operator)).

### Guard checks and operators

The `::` of a [guard check](./guards.md#guard-checks), `x :: Int`, is not an
operator, and it does not mix with any, on either side: with a binary operator,
a prefix operator, a presence test, any of the three parts of a conditional, or
another `::`, it needs parentheses. `!x :: Boolean` could be read as
`(!x) :: Boolean` or as `!(x :: Boolean)`, so it is written as one of those. In
`x :: Int + 1`, what is in doubt is where the guard ends, since a guard may come
to have [operators of its
own](../future-directions/guards-beyond-bare-names.md). It is written
`(x :: Int) + 1`.

A getter call, a method call, a bracket form, a call, and a `new` can be read in
only one way before a `::`, and need no parentheses: `a.b(c)[0] :: Int` checks
all of `a.b(c)[0]`. So does a number's sign, which is part of the number:
`-1 :: Int`.

```console
$ flan
> const x = 5
> (x :: Int) + 1
6
> (x + 1) :: Int
6
> x + 1 :: Int
(entry #4):1:7: Cannot mix `+` with `::` without parentheses.
> x :: Int ? 1 : 2
(entry #5):1:10: Cannot mix `::` with `?` without parentheses.
```

## Errors

The syntax errors of operators, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot mix `<operator>` with `<operator>` without parentheses.`` -- An
  expression with binary operators of two
  [clusters](#operator-clusters), and no parentheses to say which operands
  each takes: `??` and a [comparison operator](#comparison-operators), in
  either order (`a ?? b :==: c`, `a :==: b ?? c`); or the
  [coercion operator](#the-coercion-operator-as) `as` and any
  other (`x as Int + 1`, `x as Int instanceof Value`). The operators are
  named in the order written. Located at the second. Also a
  [prefix operator](#prefix-operators)'s form as the left
  operand of a comparison (`instanceof` among them), of `as`, or of `??`
  (`!a == b`, `!x instanceof C`, `-x as Float`, `!a ?? b`), which is written with parentheses for the
  meaning wanted
  (`!(a == b)` or `(!a) == b`), and a
  [presence test](#the--operator) directly before a `??` (`a?
  ?? b`). Located at the operator after the form. Also the `::` of a [guard
  check](#guard-checks-and-operators) with any of these, with a conditional's
  `?`, or with another `::`, whichever comes first (`a + b :: C`, `!a :: C`,
  `a :: C ? b : c`, `a ? b :: C : c`). Located at the second.
* ``Cannot use `<operator>` in an operand marked with `?` without
  parentheses.`` -- A binary operator, a conditional's `?`, or the `::` of a
  [guard check](./guards.md#guard-checks), in an operand
  marked with a prefix `?`: an
  [optional argument, element, or entry](./expressions.md#expressions), or a
  [marked result or escape](./evaluation.md#producing-void) (`=> ?x`,
  `return ?x`), which is one operand, so that what the `?` applies to
  is plain (`f(?a + 1)`, `=> ?a ?? b`). It is written `f(?(a + 1))`,
  `=> ?(a ?? b)`. Located at the operator.
* ``Cannot use `<token>` after a `?` test without parentheses.`` -- A `.`,
  `[`, or `(` directly after a [presence test](#the--operator)
  (`x?.y`, `x?[0]`, `x?(1)`), which ends its operand: `x?.y` would call `y`
  on the test's `boolean`. It is written `(x?).y`. A `[` or `(` after a `?`
  begins a conditional's second part, so for those the error is reported
  when the conditional's `:` is missing. If the `[` or `(` is not closed, the
  error is about that instead. Located at the `.`, `[`, or `(`.
* ``Cannot use a signed operand as the base of `**` without parentheses.``
  -- A base of the [arithmetic operator](#arithmetic-operators)
  `**` (its first operand) which begins with a sign or a
  [prefix operator](#prefix-operators), outside parentheses:
  `-2 ** 2`, `+2 ** 2`, `-a ** 2`, `2 ** -a ** 2`. `-2 ** 2` reads as the
  negation of `2 ** 2`, but would be `(-2) ** 2`; it is written
  `(-2) ** 2` or `-(2 ** 2)`. Located at the `**`.
* `Cannot chain comparison operators.` -- A second
  [comparison operator](#comparison-operators) after the two
  operands of a first (`a :==: b :==: c`, `a < b < c`,
  `x instanceof C == true`), `instanceof` among them: a comparison
  has two operands, and one which is itself a comparison is written in
  parentheses. Located at the second operator.
