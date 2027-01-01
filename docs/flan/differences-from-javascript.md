Differences from JavaScript and TypeScript
==========================================

Flan, and [FVAL1](../formats/fval1/README.md), the syntax of its literals,
look a lot like JavaScript and TypeScript, and the resemblance is
intentional: where the design of something ordinary is open, JavaScript's
answer is the starting point. The differences are intentional too. This
page is a guide to them for a reader who knows JavaScript or TypeScript:
for each one, what those languages do, what Flan does, and why. It defines
none of them: each entry points to where the manual specifies it.

The entries are grouped by topic: [values](#values-and-the-data-model),
[absence](#absence-void), [literal syntax](#literal-syntax),
[statements and blocks](#statements-and-blocks),
[operators and comparisons](#operators-and-comparisons),
[functions and calls](#functions-and-calls), [errors](#errors),
[classes and objects](#classes-and-objects),
[imports, capabilities, and vats](#imports-capabilities-and-vats),
[templates](#templates), and [guards and type
notation](#guards-and-type-notation).

## Reasons that recur

A few reasons account for most of the differences, and the entries below
refer to them by name:

* **"Death before confusion."** The project's
  [motto](./README.md#the-motto): a computation that can no longer be sure of
  its own state stops, rather than carrying on. In the language, it means that a
  form a reader could take two ways is an error until it is written one way, and
  that a mistake shows up where it is made, as an error, rather than as a wrong
  value somewhere later. JavaScript's leniencies (implicit conversions,
  truthiness, `undefined` for what is missing) are the kind of thing it rules
  out.
* **Values are data.** Flan's values are those of the
  [data model](./values.md), which it shares with the Common
  Fabric [`labs`](https://github.com/commonfabric/labs) project: a value is
  its content, which every format writes and reads back, and two values
  with the same content are equal and have the same hash. What has identity
  is apart from data, as an [identity-bearing
  object](./values.md#identity-bearing-objects).
* **Object capabilities.** Flan and its runtime are founded on the E language
  and the object-capability model (see the [references](./README.md#references)
  of the Flan chapter): a program has the authority it is handed, and no other.
* **Everything is a method call.** Every access form calls a method of its
  operand, and so does every operator but the few which decide whether an
  operand is evaluated or has a value, as in Smalltalk (see the same references,
  and [desugaring](./desugaring.md)).

## Values and the data model

### Values are immutable data, and objects have identity

In JavaScript, an array or an object is a mutable thing with identity: two
arrays with the same elements are different arrays, and either can be changed in
place. In Flan, an `array`, a `record`, and every other value of the data model
is data: it is its content, equal to every value with the same content, and
never changed in place. A literal such as `{ ...r, x: v }`, or a method such as
[`.with()`](../../src/flan-system/skeletons/core/base/Record.flan#with), makes a
new value; there is no `a[i] = v` and no `r.x = v`. What has identity, and may
have changing state, is an
[`object`](../../src/flan-system/skeletons/core/base/Object.flan) (a function, a
stream, an object of a class a program defines), which is equal only to itself.

Why: values are data. A value means the same thing in every vat, in every
implementation, and written out and read back, and its hash depends only
on its content. Data which never changes is much easier to reason about
than data which may ("death before confusion"), and it can be shared
freely: code which keeps a value, to write it to a stream later, say, never
has to check whether it is frozen, or make a private copy of it just in
case. In JavaScript, such defensive copies are common, and cost both time
and clarity about what the code does.

Defined in: [Values](./values.md#values),
[Equality](./comparing.md#equality), [identity-bearing
objects](./values.md#identity-bearing-objects).

### `int` and `float` are distinct types

JavaScript has one number type, the IEEE 754 double, beside the separate
`bigint`, and its arithmetic converts strings and booleans to numbers
freely, though it does not mix a `bigint` with a number. In Flan, an
[`int`](../../src/flan-system/skeletons/core/base/Int.flan) is an integer
with no fixed width and a
[`float`](../../src/flan-system/skeletons/core/base/Float.flan) is a double:
`1` and `1.0` are values of different types, and never equal. Arithmetic does
not mix them: `1 + 1.0` is a runtime error, and so is `1 == 1.0`. `/` on two
`int`s gives an `int`, truncated toward zero, as in the C family. A conversion
is written with [`as`](./operators.md#the-coercion-operator-as), and is exact or
an error: a lossy one is written out, as `x.round() as Int`.

Why: a `float` may carry error from its own computation, so an `int` and a
`float` that look alike may not be the same number, and mixing them is an error,
rather than a result which may be wrong with no sign of it ("death before
confusion").

Defined in: [`int`](../../src/flan-system/skeletons/core/base/Int.flan),
[`float`](../../src/flan-system/skeletons/core/base/Float.flan), [Arithmetic
operators](./operators.md#arithmetic-operators).

### A power of `float`s is correctly rounded

JavaScript's `**` on numbers fixes only its special cases, and gives any
other power as the engine approximates it, which may differ in the last
place from one engine to another. Flan's `**` on `float`s gives the exact
power rounded to the nearest `float`, as its other arithmetic operators
round theirs, with JavaScript's special cases.

Why: evaluation in a vat is the same in every implementation (see
[determinism](./vats.md#determinism)). It would not be if each implementation
approximated the results of an operator in its own way.

Defined in: [Exact
results](../../src/flan-system/skeletons/core/base/Float.flan#exact-results).

### Symbols are names, and have a literal

JavaScript's `Symbol.for("name")` makes a registered symbol, which has no
literal syntax and is rarely used as data. Flan's
[`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan) is a name
used as a value, written `@name` (or `@"any name"`), and is everywhere a name
is: every record key is a symbol, as are a class's name, a pickle's tag, and a
message's name. A symbol is not a string: `@abc` and `"abc"` are different
values. What JavaScript writes as `Symbol.for(text)` is `text as Symbol`, and
[`as String`](#as-converts) converts it back.

Why: a `symbol` is for the program's own names, behind the scenes, and a
`string` is for text a person reads. A symbol's length is limited (1024
code points) so that symbols stay names and are not used as strings of
another type. A `string` is still accepted where a key is given by an
expression (`r["a"]`, `{ ("a"): 1 }`), for familiarity.

Defined in:
[`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan),
[`record`](../../src/flan-system/skeletons/core/base/Record.flan).

### A record's keys have no order

A JavaScript object keeps its properties in an order: array indices first,
ascending, then its other string keys in the order they were added, and then its
symbols in theirs. A Flan
[`record`](../../src/flan-system/skeletons/core/base/Record.flan)'s properties
have no order: two records with the same properties are equal, whatever order
they were written in, and each format writes the properties sorted by key.

Why: values are data, so a value is its content and nothing else, and the
text of a record is fully determined by its content.

Defined in:
[`record`](../../src/flan-system/skeletons/core/base/Record.flan#overview-and-semantics).

### `undefined` and `null` are ordinary values

Flan keeps both of JavaScript's empty values, as values of types of their
own, [`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan)
and [`null`](../../src/flan-system/skeletons/core/base/Null.flan), each equal
only to itself. Neither means that something is missing: a record property whose
value is `undefined` is a property, and `null ?? 1` is `null`. Absence is
[`void`](#absence-void).

Why: the data model represents what JavaScript programs hold, `undefined`
and `null` included, so a value is carried as it is; and absence, which
JavaScript writes with those values, is not a value at all in Flan.

Defined in:
[`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan),
[`null`](../../src/flan-system/skeletons/core/base/Null.flan),
[Types](./values.md#types).

### Holes in arrays are written `hole`

A JavaScript array may be sparse, and reading one of its holes gives
`undefined`, unless a prototype of the array's has something at that index. A
Flan [array](../../src/flan-system/skeletons/core/base/Array.flan) may have
holes too, written `hole` (`[1, hole, 3]`, `[hole * 5]`), and a hole is not a
value: reading one produces [`void`](#absence-void). A record literal's entry
which removes a key is written `delete` (`{ ...r, a: delete }`).

Why: a hole is something a reader can see in a value, and so has a
written form of its own, as it has in FVAL1 and FVJ1; and removing a key is
an act, not a value, so it is written as one, apart from `void`.

Defined in:
[`array`](../../src/flan-system/skeletons/core/base/Array.flan#fval1-syntax),
[`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax).

### Typed data is a pickle

JavaScript gives typed data its type with a class and a prototype. In
Flan's data, the type of a value beyond the built-in ones is a tag: a
[`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan) pairs a
tag, with a version, with a payload of any value, as in
`#Point@1 { x: 1, y: 2 }`. A pickle is never mistaken for a value of another
type, and an [error](./try-and-throw.md#errors-as-values-try-and-throw)'s
problem is one.

Why: values are data. A tag and a payload are what is carried between
programs and implementations; what the tag means is for the programs which
exchange it to agree on, and the version is how that agreement evolves.

Defined in:
[`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan),
[Tags](./values.md#tags).

## Absence: `void`

### `void` is not a value

In JavaScript, `undefined` both means "no value here" and is a value: a
missing property reads as `undefined`, which can be stored, passed, and
found far from where it arose. In Flan, absence is
[`void`](./evaluation.md#producing-void), which is not a value and is never
stored. A lookup of a missing key, or of an array's hole, produces `void`, and
so does a function that returns nothing. Where a value is required (an argument,
an element, an operand, a declaration's value), an expression that produces
`void` is a runtime error.

Why: "death before confusion." Since `void` is never stored, an absent value
cannot go unnoticed and then cause an error somewhere else later. So a lookup
can produce `void`, and not be an error by itself. Accepting or producing a
possible `void` is always an explicit act, written where it happens.

Defined in: [Producing `void`](./evaluation.md#producing-void).

### Accepting `void` is marked with `?`

JavaScript's `??` gives a default for `null` and `undefined`, and its
optional arguments default to `undefined`. In Flan, each place that
accepts `void` is marked: `a ?? b`, the [`void`
wrangler](./operators.md#the-void-wrangler), yields `b` only where `a`
produces `void` (so `null ?? 1` is `null`); `x?` tests whether `x` has a value;
and a `?` before a name, an operand, or a guard marks an optional argument (`fn
(?x)`, `fn (x :: ?Int)`, or `f(?x)`), declaration (`const ?x = ...`), element,
entry, or result. `x?.y` is not optional chaining: it calls `y` on the `boolean`
that `x?` produces, and is written `(x?).y`.

Why: accepting `void` is an explicit act, written where it is done, as
above. JavaScript's `?.`, where the value before it is `null` or
`undefined`, skips the whole rest of its chain. So one mark affects every link
after it, and nothing at those links shows that. Flan has no such operator.

Defined in: [Producing `void`](./evaluation.md#producing-void), [the `?`
operator](./operators.md#the--operator), [void
contagion](../future-directions/void-contagion.md) (a direction under
consideration).

### A search that finds nothing produces `void`

JavaScript's `indexOf()` returns `-1` for what it does not find. Flan's
search methods, such as `.locate()`, produce `void`.

Why: so that `??` gives a default and `?` makes a test, as for any other
absence: `s.locateSeq(t)?` is whether `s` holds `t`.

Defined in: [The search
methods](./shared-methods.md#the-search-methods).

## Literal syntax

### Strings

* A string is written in double quotes, `"..."`, as in JSON. A code point
  is escaped as `\u{41}`, never `\u0041` or `\x41`, and `\e` is the escape
  character. A multi-line string is written between runs of three or more
  quotes, after Swift's multi-line strings.
* A string is measured and indexed by code point: `.length` is its number
  of code points, and `[i]` its code point at index `i`,
  where JavaScript counts UTF-16 code units.
* What a string is made of is `char`s, a type of its own, where JavaScript has
  only shorter strings: `s[0]` is `#char("a")`, and not `"a"`, so
  `s[0] == "a"` is an error, and `s[0] == #char("a")` is what is meant.
* A double-quoted string has no interpolation; a
  [template](#templates), in backticks, does.

Why: there is one way to write a string, as in JSON, and one escape for a
code point, which covers every code point. A string is a sequence of code
points, independent of any one encoding of text, UTF-16 included.
Double-quoted strings have no interpolation so that they are the same in
FVAL1 and in Flan, and interpolation is in backticks, as in JavaScript, for
familiarity.

Defined in:
[`string`](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax),
[Multi-line
strings](../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings).

### Numbers

* A decimal number has no unneeded leading zeros: `007` is a syntax error,
  which avoids any confusion with octal notation.
* A float's dot has a digit on each side, so `.5` and `5.` are syntax
  errors. In return, a `.` after a number which no digit follows is never
  part of it: `1.class` is a getter call on `1`, and `xs[0..3]` is a slice.
* `_` may space out the digits of a number (`1_000_000`), more loosely than
  in JavaScript or Python.
* `infinity` and `nan` are literals.

Defined in:
[`int`](../../src/flan-system/skeletons/core/base/Int.flan#fval1-syntax),
[`float`](../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax).

### No trailing commas

JavaScript and TypeScript allow a comma after the last element of an
array, the last property of an object, and the last argument of a call. In
Flan and in FVAL1, a trailing comma is a syntax error, everywhere.

Why: one rule, the same in Flan, FVAL1, and JSON. A trailing comma does not
read naturally, and its benefit, a smaller diff when an item is added, is
not worth less readable code: a diff is soon gone, and the code stays.

Defined in: [Tokens, whitespace, and
comments](../formats/fval1/README.md#tokens-whitespace-and-comments).

### Any name can be written

A JavaScript identifier is limited to identifier characters. In Flan, a
variable of any name at all is written `#ident("any name")`, and a method,
keyword, or key of any name is written as a string: `x."op +"(1)`,
`f("a b": 1)`, `{ "a b": 1 }`.

Why: to remove limits on names. A program's names are data, and may be any
symbol, so every one of them can be written.

Defined in: [Expressions](./expressions.md#expressions).

## Statements and blocks

### A line break ends a statement, by one rule

JavaScript ends a statement at a `;`, and inserts one at some line breaks
by rules that look at the next line. In Flan, outside every unclosed `(`,
`[`, or `{`, a line break ends the statement, and nothing else is
considered. To continue an expression on the next line, put it in
parentheses. So a line that begins with `.` does not continue the line
before it, and `} else {` is written on one line.

Why: one simple rule, which a reader applies by looking at the line break
alone. With it, `;` is needed only between statements on one line.

Defined in: [Top-level programs](./programs.md#top-level-programs),
[Keyword forms](./blocks.md#keyword-forms).

### Blocks and `if` are expressions

In JavaScript, a block and an `if` are statements. In Flan, a
[block](./blocks.md#blocks) is an expression, whose value is given by a
last statement `=> value`; `if`, `while`, `try`, and named blocks are
expressions too, so `const v = if (c) { => 1 } else { => 2 }` needs no
conditional operator. `{}` is always the empty record. A `=>` (or a `break` with
a value) whose value is not used is a syntax error, since it can only be a
mistake.

Why: the result is stated, with `=>`, rather than being the value of the
last statement, so that a call made at the end of a block for its effect
does not leak its value out of the block. A stated result which is not used can
only be a mistake, so it is an error where it is written ("death before
confusion").

Defined in: [Blocks](./blocks.md#blocks), [`if`](./blocks.md#if).

### No hoisting

JavaScript hoists function declarations, and `var`, to the top of their
scope. In Flan, nothing is hoisted: a name is in scope from the statement
after its declaration, a function statement's included. A run of adjacent
function and class statements is defined together, so its functions may
call one another; and imports come only at the top of a program. In a class,
too, a variable is declared before the code which uses it, where a JavaScript
class may have its fields after its constructor and its methods.

Why: definition before use, so that what a name refers to is in the text
before it, where a reader sees it, and nothing can be used before it is
initialized.

Defined in: [Function statements](./functions.md#function-statements),
[`const` declarations](./declarations.md#const-declarations),
[The order of members](./classes.md#the-order-of-members),
[Imports](./imports.md).

### Declarations

* A name is declared once per block or program, by `const`, `let`, or a
  function or class statement; an inner block may hide it.
* Only a `let` variable may be assigned: not a `const`, an argument, an
  import, or a function's name.
* An assignment is a statement, not an expression, so `if (x = 1)` and
  `a = b = c` are syntax errors; and there is no `??=`, `&&=`, or `||=`.

Why: scoping is lexical, decided by the text, and `let` follows modern
JavaScript practice. A name declared twice in one block is a confusion, and
since some of Flan's parsing depends on what a name is bound to, it would
also make some texts ambiguous. An assignment inside an expression is easy
to miss and easy to mistake for a comparison, so assignment is a statement
of its own. The compound assignments are those of the operators which are
method calls; `&&` and `||` are each an `if`, and `??` is core syntax, so
none of them has one.

Defined in: [Declarations and assignments](./declarations.md).

### A declaration's expression may not use its name

In JavaScript, `const x = x` is a `ReferenceError` when it runs (the
temporal dead zone), while `const f = (n) => f(n - 1)` is allowed, since the
use inside the function waits until it is called. In Flan, any use of the
name in its own `const` or `let` declaration's expression is a syntax error,
found when the program is parsed, a function's body in the expression
included. A function which calls itself is a function statement
(`fn f(n) => ...`), or a named function expression
(`const f = fn f(n) => ...`), whose own name is bound in its body.

Why: "death before confusion." A declaration's expression which sees
another binding of the same name, or one not yet made, does not show which
it is where it is written, so it is an error. A function that calls itself
gives itself a proper name.

Defined in: [`const` declarations](./declarations.md#const-declarations).

### An unused binding is an error

JavaScript tools may warn of a variable which is never read. In Flan, a
binding which is never read is an error, found before the program runs; one
unused on purpose is marked `unused`
(`fn onClick(unused event) { count += 1 }`). An argument which binds
nothing is the placeholder `-`, where JavaScript code conventionally names
it `_`: `xs.forEach(fn (-, x) { show(x) })`.

Why: a binding which is never read is almost always a mistake, so it is
an error. The mark is a word rather than a change of name (such as a
leading `_`) because names show in documentation. `_` is a name like any
other in JavaScript, so a `_` which is read after all is a silent bug;
Flan's `-` binds nothing, so nothing can read it.

Defined in: [Unused bindings](./declarations.md#unused-bindings).

### An unreachable statement is an error

JavaScript allows a statement after a `return`, a `throw`, or the like, where it
could never run, and tools may warn of it. In Flan, it is a syntax error. A
function statement after a `return` is one of these. JavaScript hoists it, so
that the code before it can call it, and Flan does not (see [no
hoisting](#no-hoisting)).

Why: such a statement is a mistake, or is left over from an edit. One such
mistake is common in JavaScript: a value on the line after its `return`, which
is not returned.

Defined in: [Unreachable statements](./blocks.md#unreachable-statements).

### Named blocks in place of labels

JavaScript labels a statement to `break` out of it. Flan's named
[block](./blocks.md#named-blocks-and-break), `block k { ... }`, is ended
early by `break k value`, with a value, from anywhere inside it, a function
called inside it included. `return`, `break`, and `continue` are made from
the same one primitive. The only loop is `while`: `for` loops are a
[direction under consideration](../future-directions/familiar-syntax.md).

Why: the named block is E's escape expression (see the
[references](./README.md#references) of the Flan chapter): one primitive
from which every early exit is made, and which a function made inside the
block can use to end it.

Defined in: [Named blocks and `break`](./blocks.md#named-blocks-and-break),
[`while`](./blocks.md#while).

## Operators and comparisons

### Operators are method calls

JavaScript's operators are built in, and a class cannot define them. In Flan,
every access form, and nearly every operator, calls a method of its operand:
`a + b` calls `a`'s method `op +`, `a.size` calls `get size`, and `f(x)` calls
`op ()`. The exceptions are `&&`, `||`, and `?:`, each of which is an `if`, and
`??` and the `?` test, which are about `void`. A class defines its own
arithmetic, bitwise, and prefix operators, conversions, getters, and calls by
defining those methods. It cannot define the comparisons.

Why: everything is a method call. Getters, methods, and operators are one
mechanism, so a class defines any of them the same way, and anything with
an `op ()` method can be called.

Defined in: [Desugaring](./desugaring.md),
[Getters and operators](./classes.md#getters-and-operators).

### No truthiness

In JavaScript, any value can be a test, and `&&` and `||` produce one of
their operands. In Flan, the test of an `if`, a `while`, and a conditional,
and both operands of `&&` and `||`, must be `boolean`s, and `&&` and `||`
produce a `boolean`.

Why: "death before confusion." A test which is not a `boolean` is a
mistake, which is reported where it is made, rather than a value to be
read as true or false by a rule the reader has to remember.

Defined in: [Boolean operators](./operators.md#boolean-operators),
[`if`](./blocks.md#if).

### Operators of different clusters need parentheses

JavaScript has one precedence table for all its operators, in which, for
example, `a & b == c` means `a & (b == c)`. Flan's operators come in
clusters, each with precedence among its own operators where that is long
settled (the arithmetic operators; `&&` over `||`), and operators of two
clusters are not mixed without parentheses: `a & b == c` and `a ?? b + c`
are syntax errors. A comparison may stand as an operand of `&&` and `||`.
A prefix operator before a comparison is an error too: `!a == b` is
written `!(a == b)` or `(!a) == b`.

Why: "death before confusion." A reader is never asked to remember a
precedence that is not long settled, and a form a reader could take two
ways is written one way.

Defined in: [Operator clusters](./operators.md#operator-clusters).

### Two kinds of comparison

JavaScript's `==` converts its operands, and its `===` compares them
without conversion. Flan has two families of comparison operators, neither
of which converts. The intra-type ones, `==`, `!=`, `<`, `<=`, `>`, `>=`,
and `<=>`, compare two values of one type, and comparing two of different
types is an error (`1 == 1.0` is one). The inter-type ones, written between
colons (`:==:`, `:<:`, `:<=>:`, and the rest), compare any two values, in
one total order of all values, and are never an error for their operands'
types. They differ on `float`s: `nan == nan` is `false`, as IEEE 754 has
it, while `nan :==: nan` is `true`.

Why: the intra-type comparisons need not be a total order (a `float`
follows IEEE 754), and an `int` compared with a `float` is the confusion
[above](#int-and-float-are-distinct-types), so they make it an error. The
inter-type ones serve where any two values are to be compared: sorting,
and equality as data, by which `[nan] == [nan]` too.

Defined in: [Comparison operators](./operators.md#comparison-operators),
[Equality](./comparing.md#equality),
[Order](./comparing.md#order), [the intra-type
comparisons](./comparing.md#the-intra-type-comparisons).

### Comparisons do not chain

In JavaScript, `a < b < c` compares `a < b`, a `boolean`, with `c`. In
Flan, it is a syntax error.

Why: chaining would mean `a < b && b < c`, which raises the question of
evaluating `b` twice; until that is settled, a chain is an error rather
than a surprise.

Defined in: [Comparison operators](./operators.md#comparison-operators),
[Comparison chaining](../future-directions/comparison-chaining.md) (a
direction under consideration).

### No `>>>`

JavaScript's `>>>` is an unsigned right shift of a 32-bit number. Flan has
none.

Why: an `int` has no fixed width, as a `bigint` has none, and an unsigned
shift has no meaning on a number with no fixed width.

Defined in: [Bitwise operators](./operators.md#bitwise-operators).

### `as` converts

TypeScript's `x as T` asserts a type, and changes nothing at run time;
JavaScript converts values implicitly, wherever an operator wants another
type. Flan converts nothing implicitly, and `x as C` is a conversion, by a
protocol in which either the value's side (its method `op as`) or the class's
side (`op as from`) may make the conversion: `5 as Float` is `5.0`. A class a
program defines takes part by defining either method. Converting between
text and numbers is not coercion, and `as` does not do it. What states that a
value is of a class already, as TypeScript's `as` does, is a [guard
check](./guards.md#guard-checks), `x :: C`, which is checked at run time.

Why: `as` is the one general mechanism of conversion, open to every class.

Defined in: [The coercion operator
`as`](./operators.md#the-coercion-operator-as).

### Every value has a class

In JavaScript, a primitive is an instance of no class (`1 instanceof Number` is
`false`), and reaches methods through a wrapper object. In Flan, every value has
a [class](../../src/flan-system/skeletons/core/base/Class.flan), which `.class`
gives: `1 instanceof Int` and `1 instanceof Value` are `true`. The classes of
the data types are closed: no program adds a method to `Int` or `Record`, or
extends either.

Why: a value's class says what it is and what it does (its methods), as in
Smalltalk and Python, where every value has a class.
The meaning of the data types is fixed by the data model, and shared by
every implementation, so no program changes it.

Defined in: [Classes](../../src/flan-system/skeletons/core/base/Class.flan),
[the instance-test operator
`instanceof`](./operators.md#the-instance-test-operator-instanceof).

## Functions and calls

### Keyword arguments

JavaScript and TypeScript name a call's options by passing one plain
object, `f(x, { unit: "cm" })`, which the function takes apart. Flan has
keyword arguments: `f(x, unit: @cm)`, declared by
`fn f(x, unit: u)`, with required and optional keywords, and a keyword
rest argument and spread for passing them on.

Why: a plain object of options, written out at every call, detracts from
readability. A keyword argument is part of the call, not a hidden record:
a call's keywords are checked against the function's declared arguments, and a
missing required keyword or an unknown one is an error at the call.

Defined in: [Keyword arguments](./functions.md#keyword-arguments).

### `:name` is the shorthand for `name: name`

JavaScript's shorthand `{ a }` is `{ a: a }`. Flan's is `:a`, in a record
(`{ :a, b: 1 }`), a keyword argument passed in a call (`f(:a)`), and a
keyword argument declared by a function (`fn f(:a)`); `{ a }` is a syntax
error which says to write `:a`.

Why: one shorthand, the same for a record entry and a keyword argument,
whose `:` shows what it stands for.

Defined in:
[`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax),
[Keyword arguments](./functions.md#keyword-arguments).

### A record's properties are reached with brackets

In JavaScript, `o.x` reaches a property and a method alike, so the two can
collide. In Flan, `r[@x]` (or `r["x"]`) reaches a record's property, and
`.x` is only ever a getter or a method: `r.size` is the number of
properties, whatever keys `r` has.

Why: record keys and methods both reached with `.` is a trouble JavaScript
lives with and cannot fix, so Flan keeps them apart from the start.

Defined in: [Getter calls, method calls, bracket forms, and
calls](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls).

### A function is an object

JavaScript's functions are objects of a kind of their own. In Flan, a
[function](../../src/flan-system/skeletons/core/base/Function.flan) is an object
which has the method `op ()`, and anything with that method can be called, an
object of a class included.

Why: everything is a method call, and calling is the method `op ()`, no
more and no less.

Defined in:
[Functions](../../src/flan-system/skeletons/core/base/Function.flan),
[`object`](../../src/flan-system/skeletons/core/base/Object.flan).

### `fn` makes every function

JavaScript makes a function with `function` or with an arrow,
`(x) => x * 2`. Flan has one word for both, `fn`: `fn double(x) => x * 2`,
`fn (x) { ... }`, as a statement or as an expression, named or not.

Why: it is short, and one form serves every function.

Defined in: [Functions](./functions.md).

### `forEach` passes the index first

JavaScript's `forEach()`, `map()`, and `filter()` call their function with
the element first, `(value, index)`. Flan's call it with the index or key
first, `(index, value)`, on an array as on a record, a string, or a
`blob`.

Why: one order, the same for a record's `(key, value)` and an array's
elements. These methods are used a great deal, and an order which differed
from one type to another would make for friction and mistakes.

Defined in: [The visiting
methods](./shared-methods.md#the-visiting-methods).

### Slices are written with brackets

JavaScript takes part of an array or a string with a method,
`s.slice(1, 3)`. Flan writes a slice in brackets: `s[1..2]` includes its
end, and `s[1..!3]` does not.

Why: values are immutable, so a modified copy of a value is made often,
and the operations that make one are written to be compact and readable.

Defined in: [Getter calls, method calls, bracket forms, and
calls](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls),
[Slices](./shared-methods.md#slices).

### A method call can be held as a value

JavaScript has no value for a method call itself: a call can be made, but
not held, passed, or taken apart (short of a function which makes it).
Flan's [`message`](../../src/flan-system/skeletons/core/base/Message.flan) is
a method call with its target taken away, `#.round(2, mode: @half)`, as data,
and <code><i>target</i>(&#42;<i>message</i>)</code> applies one: it is written
as a call, with a `*` before the message, as C writes a dereference of a
pointer.

Why: so that a call can be held, passed, compared, and taken apart, as any
value can.

Defined in:
[`message`](../../src/flan-system/skeletons/core/base/Message.flan),
[Applying a
message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message).

## Errors

### What is thrown is an `Error`, whose problem is data

JavaScript throws any value. Flan throws an
[`Error`](../../src/flan-system/skeletons/core/base/Error.flan): `throw` takes
an `Error`, or a pickle, which becomes the problem of a new one, and anything
else is an error. An error's problem is a
[pickle](../../src/flan-system/skeletons/core/base/Pickle.flan), data which says
what went wrong: the system's own are tagged
<code>core.problem.<i>Name</i>@1</code>. `try` is an expression.

Why: what a `catch` catches is known by its class, with no test of its
shape; and what went wrong is said by a tagged, versioned value, data a
program can test and take apart, rather than by a message string (which a
function makes from the problem when a person is to read it).

Defined in: [Errors as values](./try-and-throw.md#errors-as-values-try-and-throw).

### Some errors cannot be caught

In JavaScript, a `catch` catches everything thrown, and a `finally` runs
however its `try` is left.
In Flan, an error past one of the implementation's [limits](../limits.md),
a failure of the engine (such as running out of stack), a use of an object
before its construction is complete, and a use of a class's variable before it
is assigned end the run: no `catch` catches them, and no `finally` runs.

Why: "death before confusion." Past a limit, the program is outside what
is promised, so as little of it as possible runs; and a half-made object
must never be used as if it were whole. The program's caller, or another
vat, sees the failure, from outside.

Defined in: [Errors as values](./try-and-throw.md#errors-as-values-try-and-throw),
[Errors which end the run](./errors.md#errors-which-end-the-run),
[Readiness](./initialization.md#readiness),
[Uses before assignment](./initialization.md#uses-before-assignment).

## Classes and objects

### State is private, and methods are marked `public`

A JavaScript object's fields and methods are public unless declared with
`#`, and a subclass shares its superclass's fields. In a Flan class, an
instance variable is named by its bare name (`x`, not `this.x`) in its
class's code only, private even to subclasses and to other objects of the
class; a method is what is marked `public`; and a helper function, `fn`, is
private. Code reads another object's state through that object's methods.

Why: an object's authority is exactly what its methods expose, as object
capabilities have it. An object's state is written as object state, by the
bare name, rather than as a property or a closure's variable; and `public`
makes a method a thing of its own, distinct from a function, with room for
other access levels.

Defined in: [Instance variables](./classes.md#instance-variables),
[Methods](./classes.md#methods), [Subclasses](./classes.md#subclasses).

### `this` is lexical

In JavaScript, `this` in a function depends on how the function is called,
so a method passed as a callback loses its object, and an arrow function
is what keeps it. In Flan, `this` in a class's code is bound as any
variable is, by where it is written: a function made inside a method, and a
helper function handed out, still operate on their own object.

Why: `this` is the word JavaScript readers know, and it is bound lexically,
as every name in Flan is and as an arrow function's `this` is in
JavaScript.

Defined in: [`this`](./classes.md#this).

### Construction makes the whole object first

In JavaScript, a subclass's constructor gets its object from `super()`, usually
one that the topmost class's constructor began with. So it does nothing with
`this` before then, and a superclass's constructor can call a subclass's method
before the subclass has set its fields. In Flan, `new` makes the whole object
first, so a subclass's initializers, and its constructor's statements before
`super(...)`, may assign its instance variables. The object is **ready** when
`new` returns it, and a call of its methods before then ends the run. The parser
checks that each constant instance variable is assigned exactly once on every
path.

Why: "death before confusion." An object which is not yet whole is never used as
if it were. A use which the parser can find is a syntax error, and one which is
found only at run time ends the run.

Defined in: [The constructor](./classes.md#the-constructor),
[Subclasses](./classes.md#subclasses),
[Initialization](./initialization.md).

### Each class has its own copy of its superclasses' static variables

In Java, a static variable belongs to the class that declares it, one
variable shared with its subclasses. In JavaScript, a static field is a
property of the class that declares it, which a subclass reaches through
its prototype until an assignment through the subclass (`this.count++` in
a static method, say) gives the subclass one of its own. In Flan, a class
is made as an object is, with a part for each class over it, and each
class has its own copy of the static variables of the classes over it,
made by their static initialization.

Why: a class's initialization is made parallel to an object's: a class is
its metaclass's instance, made as any instance is. Each class having its
own copy is useful in its own right, and anything which should exist once
for a whole hierarchy goes in the scope outside the class.

Defined in: [Class initialization](./initialization.md#class-initialization).

### A constructor's argument can be an instance variable

In JavaScript, a constructor assigns each field from its arguments,
`this.x = x`. In Flan, a constructor argument named like an instance
variable binds it, so `constructor(x, y) {}` makes a `Point` of its arguments.
[CoffeeScript's](https://coffeescript.org/#classes) `constructor: (@x, @y) ->`
and TypeScript's [parameter
properties](https://www.typescriptlang.org/docs/handbook/2/classes.html#parameter-properties),
`constructor(public x: number)`, are precedents for this.

Why: an instance variable's bare name then means the same thing everywhere
in its class, never `this.x`, and the common case, a constructor which
stores its arguments, is short.

Defined in: [The constructor](./classes.md#the-constructor).

### `final` classes and methods

JavaScript has no way to keep a class from being extended, or a method from
being replaced. Flan's `final` does both: no class extends a `final` class,
and no subclass defines a `final` method. Every built-in class but `Object`
is final, or, for `Value`, `Any`, `DataFormat`, and `InputStream`, sealed.

Why: a class closed to extension, or a method closed to replacement, does
what its own text says, so code holding one of its objects can rely on it,
as object capabilities want. The word is Java's, for [such a
class](https://docs.oracle.com/javase/specs/jls/se21/html/jls-8.html#jls-8.1.1.2)
and such a method alike.

Defined in: [Final methods](./classes.md#final-methods),
[Subclasses](./classes.md#subclasses).

## Imports, capabilities, and vats

### No ambient authority

A JavaScript program has whatever globals its host gives to every program. In
Node.js, those have `process` and `fetch` among them, and any program can import
`node:fs`, the file system's module. A Flan program's global environment binds
no names: it imports what it uses from the `core:` sources and from [modules of
its own](./imports.md#projects), which convey no authority, and it has its vat's
capabilities (`stdout`, `stdin`, `fileSystem`, `vats`, and the like) only if its
vat is granted them, through the names it uses free. No import reaches a
capability. Every program has a small universal prelude (the classes of the data
types, `Error`, `Function`, and `intrinsics`), as Java has `java.lang`.

Why: object capabilities. A program has the authority it is handed and no
other, so what it can do is decided by whoever runs it, who may hand it a
mock `stdout`, or nothing at all.

Defined in: [The global
environment](./grant.md), [Import
sources](./imports.md), [The
grant](./grant.md#the-grant).

### `debugger` is a capability, not a statement

In JavaScript, `debugger` is a reserved word, and the statement `debugger;`
pauses the program there when a debugger is attached. In Flan, `debugger` is
an ordinary name, which `fvi` and `flan` grant to the program they run, bound
to an object that shows a value with its objects' private state:
`debugger.inspect(value)`, named after Node.js's `util.inspect()`, gives it
as a `string`.

Why: object capabilities. An object's state is its own, so a value which reveals
it is authority, which a program has only if it is granted it.

Defined in:
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan).

### Imports are at the top of a program

A JavaScript `import` is hoisted, and `import()` loads a module at run time.
Flan's imports come only at the top of a program, and every one is resolved
before anything is evaluated. A binding is renamed as destructuring writes it,
`import { json: j } from core:dataFormats`, not with `as`; and a source is
written <code><i>scheme</i>:<i>path</i></code>, such as `core:base`, which
names a module, and not a file.

A program's own modules are named from the directory of its
[project](./imports.md#projects), whose program is in a file `project.flan`. No
file such as `package.json` is looked for, there or further up. A module which
is a directory, `foo/`, has its text in `foo/foo.flan`, and not in an `index`
file, so that a file's name shows which module it has. In a source, `this:` is
much as `./` is in an import of Node.js's, from the directory of the importing
file: `this:w` is like `./w.js`, and `this:z.w` like `./z/w.js`. There is
nothing like `../`. A file imports from further up in its own module by
`module:`, and anything else by its public name from the project's directory, as
in `project:a.b`.

A module can be private to the one whose directory it is in, or to the project.
It is so by default, and is public only by an [`export
module`](./imports.md#exporting-a-module) there. In Node.js, the
[`exports`](https://nodejs.org/api/packages.html#package-entry-points) of a
`package.json` do as much for a package, whose own files can still import any
other by its path.

Why: every import is known before anything runs, written where a reader
sees it, with no hoisting. A name which is not a path means the same wherever a
module's text comes from. `as` is Flan's [coercion
operator](#as-converts), which has no meaning in an import.

Defined in: [Imports](./imports.md).

### Vats, and no `async` yet

JavaScript runs a program on an event loop, with promises and `async` functions.
Flan runs a program in a [vat](./vats.md), after E's: one
thread of control and the objects made in it,
[deterministic](./vats.md#determinism), so that nothing in it
varies but its input, from one run or one implementation to another. A program
granted [`vats`](./vats.md#making-a-vat) runs another program in a vat of its
own, with only what it is granted. A call into another vat runs to its end
before it returns; there is no `async`, `await`, or promise yet.

Why: object capabilities, and vats as E has them. Calls between vats are
to become eventual sends, giving promises, as in E; a synchronous call is
the first step there.

Defined in: [Vats](./vats.md).

## Templates

A JavaScript [template
literal](https://tc39.es/ecma262/2026/#sec-template-literals),
`` `n is ${n}` ``, converts each hole's value to a string, and its text takes
the escapes of a string. A Flan [template](./templates.md) is written the same
way, but its text is raw to the parser, `$` being its one special character
(`` $` `` for a backtick, `$$` for a `$`); a hole's value which is not a
`string` is rendered in the compact [`debug` form](../formats/debug.md), not by
a `toString()`; and a hole takes keyword arguments, such as `minWidth`.

Why: a template is a call of an interpolator, so that interpolators other
than the standard one can be written, as JavaScript's tagged templates
allow; the standard one cooks the text by the escapes of a string, as a
double-quoted string is read.

Defined in: [Templates](./templates.md).

## Guards and type notation

TypeScript writes a type after a `:`, `index: number`. Flan and this manual
write a guard (or documentation type) after `::`, `index :: Int`. On function,
method, and constructor arguments, on `const` and `let` declarations, and on
`const` and `let` class members, `::` followed by a guard name is Flan syntax,
checked on each call, declaration, or assignment; on function and method
results, `::` followed by a guard name (checked on each call) or `:: void`
(enforced at parse time, with no runtime cost) is Flan syntax. So is `::`
followed by a guard name after an expression, `f(x :: Int)`, a [guard
check](./guards.md#guard-checks), which is checked each time that it is
evaluated. A `?` before the
guard, `index :: ?Int`, [allows `void`](./guards.md#guards-which-allow-void),
where TypeScript writes an optional argument's `?` after its name, `index?:
number`. Compound forms (`|`, `[...Type]`), field types, and `type` declarations
remain the manual's notation; the manual keeps `type Name = ...` and the word
"type" for that notation out of programmer familiarity and precedent with
TypeScript, even as the syntax is meant to grow into Flan's guards.

Why: `:` is taken. It separates a keyword from its argument and a record key
from its value, `f(x, unit: @cm)`, so a guard written with `:` would read as
one of those. And Flan calls its runtime-checked `::` annotations **guards**
(after E) rather than types, because they are dynamic values checked through
`.accepts()` / `.assertAccepts()` rather than a static type system.

Defined in: [Argument guards](./functions.md#argument-guards),
[Result guards](./functions.md#result-guards),
[Guards](./guards.md), and
[Documentation guidelines](../development/documentation-guidelines.md#form).
