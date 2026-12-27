Desugaring
==========

Flan has a small **core**: the nodes of the [Flan AST](./ast/README.md). Every other
form a program writes is defined by what it **desugars** to, a combination of
core forms, and means what that combination means. This page collects those
definitions in one place: for each form, the method it calls, or the core
forms it is made of. The other pages of the manual state what each form does,
and this one what each form is defined as. The exact nodes each form parses to
are on the AST page's [from text to nodes](./ast/from-text.md).

## The core

The core of an expression is a variable, a literal, a parenthesized
expression, a
[message](../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax)
`#.name(arguments)` whose arguments are plain, where `name` is an identifier or
a string and each argument is an expression, and the
[application](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)
of a message to an expression, `a(*m)`. The method call `.name(arguments)` is
the application of the message of its name and arguments: `a.name(x, k: y)` is
`a(*#.name(x, k: y))`, and the two parse to the same node. A message whose
arguments are not plain (with a spread, an optional argument, a computed
keyword, or a keyword spread), or whose name is computed, is the call of the
intrinsics object's method `message` (see [literals with expressions in
them](#literals-with-expressions-in-them)). A variable's two spellings, the
identifier and <code>#ident("<i>name</i>")</code>, are one form written two
ways: neither is defined by the other. (A [`const`
declaration](./declarations.md#const-declarations) and a [function
statement](./functions.md#function-statements) are statements, and no form of
expression is defined by them or defines them.)

These are core too, each a node of the AST with a meaning of its own:

* The [`void` wrangler](./operators.md#the-void-wrangler), `a ?? b`. It is
  what `a` produces if that is a value, and otherwise what `b` produces, and
  it cannot be a call of a method of `a`, since where `a` produces `void`
  there is no receiver to call one on.
* The [guard check](./guards.md#guard-checks), `x :: G`. It is what `x`
  produces, once `G.assertAccepts()` has been called with it. It cannot be a
  block with a guarded `const`, which evaluates its guard first, nor a call with
  `G` as an argument, since `G` must be the name of an [immutable
  binding](./guards.md#names-in-a-guard).
* The forms that direct evaluation: a [block](./blocks.md#blocks), an
  [`if`](./blocks.md#if), a [function](./functions.md#functions), the loop
  that a [`while`](./blocks.md#while) is made of, a `try` and a `throw`
  ([errors as values](./try-and-throw.md)), a
  [class statement](./classes.md), and the test of whether an expression
  produces `void`, which the [`?` operator](./operators.md#the--operator) is
  made of.

Every other form is defined by a transformation into the core rather than by a
meaning of its own, most as a call of a method whose name the form gives. A
form means what its core form means, and the core form may always be written
out instead: `xs.length`, `xs."get length"()`, and
`xs(*#."get length"())` are the same method call.

```console
$ flan
> const xs = ["a", "b"]
> xs.length
2
> xs."get length"()
2
> xs(*#."get length"())
2
> xs[1]
"b"
> xs."op []"(1)
"b"
> const double = fn (x) => x * 2
> double(3)
6
> double."op ()"(3)
6
```

So everything a value responds to is a method of its class, and a method is
identified by its whole name. A class may have a getter and another method
whose names differ only by the `get `, and they are two methods: the getter
call `.hash` calls a method `get hash`, not the method `hash`, and the method
call `.length()` calls a method `length`, not the getter `get length`. The
transformations apply to a form as it is written, whatever its name: the
getter call `."get length"` calls a method `get get length`.

## Access forms

Each of these follows an expression, its receiver, and is a method call on
it:

| Form | Is the method call |
|:-----|:-------------------|
| the getter call `a.name` | `a."get name"()` |
| the bracket form `a[k]` | `a."op []"(k)` |
| the slice form `a[s..e]` | `a."op [..]"(s, e)` |
| the slice form `a[s..!e]` | `a."op [..!]"(s, e)` |
| the call `f(x, y)` | `f."op ()"(x, y)` |
| `new C(x, y)` | `C."op new"(x, y)` |

* A slice form with no end calls its method with the start alone; one with no
  start has the start `0`.
* `new`'s method `op new` is the class's own, and for a
  [class a program defines](./classes.md) it makes an object and runs the
  class's constructor (see [objects](./classes.md#objects)). No node is
  `new`'s own: `new C(x)` is a call.
* The bracket form, the slice forms, the call, and the four prefix operators
  (below) are the **operator forms**: the forms whose method is named for the
  form's operator, where a getter call's and a method call's is named by the
  name written after the `.`. The method of an operator form is named `op`, one
  space, and the operator with nothing inside it. That describes the names, and
  is not a rule for making one from a form: the name of each operator form's
  method is the one stated here.

Where a value's class lacks the method, each of the forms defined as a method
call reports that in its own words (see the
[runtime error catalog](./errors.md#runtime-error-catalog)); every other error
is the core form's.

## Prefix operators

Each [prefix operator](./operators.md#prefix-operators) is a call of a method
of its operand, with no arguments:

| Form | Is the method call |
|:-----|:-------------------|
| `!a` | `(a)."op !"()` |
| `~a` | `(a)."op ~"()` |
| `+a` | `(a)."op +"()` |
| `-a` | `(a)."op -"()` |

## Binary operators and the intrinsics object

A [comparison](./operators.md#comparison-operators),
[arithmetic](./operators.md#arithmetic-operators),
[bitwise](./operators.md#bitwise-operators),
[coercion](./operators.md#the-coercion-operator-as), or
[instance-test](./operators.md#the-instance-test-operator-instanceof) operator
is a call of a method of the [intrinsics
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan), not of an
operand, named `infix`, one space, and the operator, with the two operands as
its arguments. The object is written `intrinsics` here, though the call reaches
it without looking up any variable, so what a program binds has no bearing on
what an operator does (see [the intrinsics object](./ast/intrinsics-object.md)
on the AST page).

| Form | Is the call | Which then |
|:-----|:------------|:-----------|
| `a + b`, and `-`, `*`, `/`, `%`, `**` | `intrinsics."infix +"(a, b)` | calls `(a)."op +"(b)` |
| `a << b`, and `>>`, `&`, `^`, `\|` | `intrinsics."infix <<"(a, b)` | calls `(a)."op <<"(b)` |
| `a == b`, and `!=`, `<`, `<=`, `>`, `>=`, `<=>` | `intrinsics."infix =="(a, b)` | compares the two |
| `a :==: b`, and `:!=:`, `:<:`, `:<=:`, `:>:`, `:>=:`, `:<=>:` | `intrinsics."infix :==:"(a, b)` | compares the two |
| `x as C` | `intrinsics."infix as"(x, C)` | asks `x`'s `op as`, then `C`'s `op as from` |
| `x instanceof C` | `intrinsics."infix instanceof"(x, C)` | calls `C."op instanceof from"(x)` |

* An arithmetic or bitwise operator's method calls the first operand's method
  of the same operator with the second, and that method is its class's (see
  [`Int`](../../src/flan-system/skeletons/core/base/Int.flan#operators) and
  [`Float`](../../src/flan-system/skeletons/core/base/Float.flan#operators)).
* A comparison's method gets its result by calling one of the first value's
  methods `op :==:`, `op :<=>:`, `op ==`, and `op <=>`, which every value has
  (see [what an operator does](./comparing.md#what-an-operator-does)).
* `as` calls the method of the value's side, and then, if that has no
  conversion, the method of the class's side, by [the coercion
  protocol](./operators.md#the-coercion-operator-as).
* `instanceof` calls `C`'s method `op instanceof from`, which is a class's own.

A [compound assignment](./declarations.md#let-declarations-and-assignments),
<code><i>name</i> <i>op</i>= <i>expr</i></code>, is the assignment of the
operator's call, <code><i>name</i> = intrinsics."infix <i>op</i>"(<i>name</i>,
<i>expr</i>)</code>, the expression its right operand whole and the variable
read once.

## Forms defined as `if`

The [boolean operators](./operators.md#boolean-operators) and the
[conditional operator](./operators.md#the-conditional-operator) are not calls:
each is an [`if`](./blocks.md#if), so that only what decides the result is
evaluated, and an operand which is not a `boolean` is the `if` test's error.

| Form | Is |
|:-----|:---|
| `a && b` | `if (a) { => if (b) { => true } else { => false } } else { => false }` |
| `a \|\| b` | `if (a) { => true } else { => if (b) { => true } else { => false } }` |
| `c ? a : b` | `if (c) { => a } else { => b }` |

## Forms of `void`

* The presence test `a?` is `IsVoid(a)."op !"()`: a call of `op !` on what an
  `IsVoid` of the operand produces, an AST node which has no syntax of its own
  and produces `true` when its expression produces `void` (see
  [`IsVoid`](./ast/IsVoidAst.md)).
* A call with an optional argument, `f(?x)`, passes its positional
  arguments as one array, made as an array literal of the same items would
  be (see [`Call`](./ast/CallAst.md#calls-whose-message-is-made-as-they-run)).
  An optional element, `[?x]`, is a spread of an array of its operand's value,
  or of an empty array. An optional entry, `{ k: ?x }`, is a call of `with` on
  the empty record, with its key, and with its operand as an optional argument.
  So where `x` produces `void`, the call has only the key. An indexed entry with
  an optional value, `[(i): ?x]`, is the same with arrays' `with` (see
  [arrays](./ast/from-text.md#arrays) and
  [records](./ast/from-text.md#records)).
* A marked result (`=> ?x`) is its operand itself, with the block's or the
  function's `resultOpt` set (see [`Block`](./ast/BlockAst.md) and
  [`Function`](./ast/FunctionAst.md)). A marked escape
  (`return ?x`, `break ?x`, `break k ?x`) calls the breaker's `break` with
  `x` as an optional argument.

## Literals with expressions in them

A [computed value](./expressions.md#expressions), a literal with an expression,
a spread, or a `delete` entry in it, is calls of methods, and means the value
they build. (An [impossible literal](./expressions.md#expressions) is a syntax
error instead.) The calls are:

* A pickle with anything but a literal payload is
  <code>intrinsics.pickleFrom(<i>tag</i>, <i>payload</i>)</code>, a call of the
  intrinsics object's method
  [`.pickleFrom()`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#picklefrom).
* A [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax)
  with anything but a literal unit and a literal number is, likewise,
  <code>intrinsics.quantFrom(<i>unit</i>, <i>value</i>)</code>; and a
  [`#hash[...]`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax)
  with anything but a literal tag and a literal `blob` is
  <code>intrinsics.hashFrom(<i>tag</i>, <i>blob</i>)</code>.
* A [`char`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax)
  with anything but a literal converts its argument as
  [`as`](./operators.md#the-coercion-operator-as) does: `#char(x)` is
  `intrinsics."infix as"(x, intrinsics.Char)`, `intrinsics.Char` being the class
  `Char`. A variable of the program named `Char` does not change what the form
  means. It is otherwise the same as `x as Char`.
* A
  [message](../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax)
  whose name is computed or whose arguments are not plain (see [the
  core](#the-core)) is <code>intrinsics.message(<i>name</i>, <i>args</i>,
  <i>keywords</i>)</code>, a call of the intrinsics object's method
  [`.message()`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#message),
  its positional arguments the array literal of the same items, and its keyword
  arguments the record literal of the same entries, left out where it has none:
  `#.m(a, ...xs, k: b)` is `intrinsics.message(@m, [a, ...xs], { k: b })`.
* An array literal of elements alone is a call of the intrinsics object's method
  `array`, and a record literal of keys and values alone one of `record`:
  `[1, (x)]` is `intrinsics.array(1, x)`, and `{ a: 1, b: (x) }` is
  `intrinsics.record(@a, 1, @b, x)`.
* Any other array or record literal is made of pieces: stretches of such
  elements or entries, spreads, and the like, each an array or a record of its
  own. It is the call of `concat` on the empty array, or of `overlay` on the
  empty record, with all of them, so that `[1, (x), ...y]` is
  <code>[].concat(intrinsics.array(1, x), <i>y as an array</i>)</code>, and
  `{ ...r, a: (x) }` is <code>{}.overlay(<i>r as a record</i>,
  intrinsics.record(@a, x))</code>. A `delete` entry is then a call of `without`
  on the result, and an array's indexed entries are calls of `with` and
  `without`. The AST page's [arrays](./ast/from-text.md#arrays) and
  [records](./ast/from-text.md#records) give the whole rule.
* A **spread**, in a literal or among a call's arguments, converts its
  operand as [`as`](./operators.md#spreads-and-as) does: an array literal's
  spread and an argument spread are `intrinsics."infix as"(x,
  intrinsics.Array)`, and a record literal's spread and a keyword spread
  `intrinsics."infix as"(x, intrinsics.Record)`, `intrinsics.Array` and
  `intrinsics.Record` being the classes `Array` and `Record`. A spread of a
  literal array (or record) is that literal, with no call. The methods which a
  literal calls convert nothing themselves.

## Templates

A [template](./templates.md#templates) is a call of the intrinsics object's
method `interpolate`, with an array of the template's literal pieces and then
a record for each of its holes: `` `a${x}b` `` is
`intrinsics.interpolate(["a", "b"], { value: x })`. A hole's record also has
its directive's `name` and its `keywords`, where it has them, as the
[templates page](./templates.md#templates) describes. The pieces are the
template's text as written, but for the syntax's `$` escapes (`$$` and
`` $` ``): `interpolate`, the standard interpolator, cooks their backslash
escapes (see [escaping](./templates.md#escaping)), so that `` `a\n` `` is
`intrinsics.interpolate(["a\\n"])`.

## Escapes and loops

`break`, `continue`, and `return` are each a call of the method `break` of a
[breaker](../../src/flan-system/skeletons/core/base/Breaker.flan):

* A [named block](./blocks.md#named-blocks-and-break), `block k { ... }`,
  binds a breaker under the name `break k`, and `break k v` is
  `#ident("break k").break(v)` (with no argument for `break k`).
* A [`while`](./blocks.md#while) is two named blocks around a loop:

  ```scala
  while (c) { body }   is
  block break { loop { block continue {
    if (c) { body } else { #ident("break break").break() } } } }
  ```

  so `break` is `#ident("break break").break()`, <code>break
  <i>value</i></code> is <code>#ident("break break").break(<i>value</i>)</code>,
  and `continue` is `#ident("break continue").break()`, the words `break` and `continue` being reserved so that no `block` of
  those names can be written directly.
* A [function](./functions.md#functions) (or a class's constructor or static
  block) whose body uses `return` binds a breaker under `break return` around
  its body, and `return v` is `#ident("break return").break(v)`.

In each, the reference to the breaker stands for the words which say which one
it is (`break`, `break k`, `continue`, or `return`), and the call for all of the
form, its value included (see [spans](./ast/spans.md)).

## Argument guards

An [argument guard](./functions.md#argument-guards) stays on its
[`Arg`](./ast/ArgAst.md) node in the AST (it is not rewritten away at parse
time). Each argument guard is evaluated **once when the function is
constructed** (in declaration order, before the result guard; or once a
[run](./functions.md#function-statements) settles, or at the end of the static
declaration phase for a static-member-scoped guard on a static method or static
helper) in the scope around the function rather than among its arguments or a
function expression's own name, and kept with the function (or class / class
part). As in every [guard](./guards.md#names-in-a-guard), _Guard_ must refer to
an immutable binding (`let` variables are rejected at translation time with
[`MutableGuard`](./errors.md#mutableguard)). On each call, after passed values
are bound and before the body runs, each guarded argument is checked in
declaration order against the stored guard's
<code>.assertAccepts(<i>arg</i>)</code>, skipping an optional argument when the
call omits it:

```scala
fn f(x :: Int, y :: ?String) { body }   means (with G1 = Int, G2 = String once)
fn f(x, ?y) {
  G1.assertAccepts(x)
  if (y?) { G2.assertAccepts(y) }
  body
}
```

A failed check throws whatever <code><i>Guard</i>.assertAccepts(<i>arg</i>)</code>
throws (for a class, `NotAccepted`, located at the call site like an
argument-count or missing-keyword error); nothing wraps or relabels it.

## Result guards

A [result guard](./functions.md#result-guards) stays on its
[`Function`](./ast/FunctionAst.md) node as `resultGuard` (a `VarRef`, an
[`OptionalGuard`](./ast/OptionalGuardAst.md), or a
[`VoidGuard`](./ast/VoidGuardAst.md)) rather than being rewritten away at parse
time.

For a `VarRef` result guard, _Guard_ is evaluated **once when the function is
constructed** (after its argument guards; or once its run settles, or at the
end of the static declaration phase for a static-member-scoped guard) in the
scope around the function rather than among its arguments or a function
expression's own name (and required to name an
[immutable binding](./guards.md#names-in-a-guard), never a `let`), and kept with
the function. Each call behaves as if the body (including the `return` breaker
block, when the body uses `return`) were evaluated to a result and then checked
once against the stored guard before returning:

```scala
fn f(x) :: Int { body }   means (with R = Int once)
fn f(x) {
  const r = block return { body }
  R.assertAccepts(r)
  => r
}
```

Every normal exit -- an `=>` body, a block's final `=>`, any `return x`, or
falling off the end -- passes through the one check. Producing `void` fails
with ``Cannot return `void` from this function.``
([`VoidResult`](./errors.md#voidresult)), and a failed check throws whatever
<code><i>Guard</i>.assertAccepts(<i>r</i>)</code> throws, located at the result
guard inside the function (nothing wraps or relabels it). Throws and outer
named `break`s bypass the check.

For an `OptionalGuard`, _Guard_ is the one inside it, evaluated at the same time
and kept the same way, and only a result which is a value is checked against it:

```scala
fn f(x) :: ?Int { body }   means (with R = Int once)
fn f(x) {
  const ?r = block return { body }
  if (r?) { R.assertAccepts(r) }
  => ?r
}
```

For `:: void` (`VoidGuard`), all rules are enforced at parse time (and when
reading AST data): the body cannot have a result expression or a `return` with
an expression. Because no value can ever leave the function, translation adds
nothing -- a `:: void` function translates exactly as one with no result guard,
with no runtime check and no extra cost.

## Declaration guards

A guard on a [`const`](./declarations.md#const-declarations) or
[`let`](./declarations.md#let-declarations-and-assignments) declaration stays
on its [`VarDef`](./ast/VarDefAst.md) node as `guard` (a `VarRef`) rather than
being rewritten away at parse time. When the declaration runs, it evaluates its
guard once just before its initializer (failing at the guard if the name is
unbound or produces `void`), checks the initializer's value against the guard
(skipping `void` on an optional declaration), and then binds the name:

```scala
const x :: Int = expr          means
const x = { const G = Int; const v = expr; G.assertAccepts(v); => v }

const y :: ?String = expr      means
const ?y = { const G = String; const ?v = expr; if (v?) { G.assertAccepts(v) }; => ?v }
```

For a guarded `let` declaration (`let x :: G = expr`, `let x :: ?G = expr`, or
`let x :: ?G`, whose initializer is the empty block producing `void`), the guard
is evaluated once when the declaration runs, just before the initializer, and
every write to the variable -- the initializer's value and every later
[`VarSet`](./ast/VarSetAst.md) targeting that variable (plain, compound `+=`
and the rest, optional `x = ?operand` when non-`void`, or inside a closure) --
is checked against it before the variable is updated.

The guard name resolves in the same scope as the initializer (so the declared
name itself is not in scope there) and must refer to an
[immutable binding](./guards.md#names-in-a-guard), never a `let`. A failed check
throws whatever <code><i>Guard</i>.assertAccepts(<i>v</i>)</code> throws,
located at the guard for a declaration and at the assignment for a `VarSet`
(nothing wraps or relabels it). An unguarded `const` or `let` (and assignments
to an unguarded `let`) incurs no check and no extra cost.

## Errors

A [`throw`](./try-and-throw.md) is a node of its own, not a call: it makes
the error that a [`new`](#access-forms) of `Error` would, at the `throw`.
<code>throw <i>pickle</i></code> throws what <code>new
Error(<i>pickle</i>)</code> makes, and the braced form, <code>throw {
<i>problem</i>, <i>keyword arguments</i> }</code>, what <code>new
Error(<i>problem</i>, <i>keyword arguments</i>)</code> makes (see
[`Throw`](./ast/ThrowAst.md)).

## Classes

* A [class statement](./classes.md) is a [`Class`](./ast/ClassAst.md) node,
  among its block's function statements, and `this` is a reference to a
  variable, `#ident("class this")`, which the class's code binds; its name is
  neither an identifier nor a reserved word, so `#ident("this")` is another
  variable. A [class expression](./classes.md#class-expressions) is
  a `Class` node where it stands, with no `name` for an anonymous class.
* The forms above call an object's methods by the names in their tables, as
  for any value, so a class defines a getter or an operator's method by
  naming a public method so (see
  [getters and operators](./classes.md#getters-and-operators)).
* The methods `new`, `as`, and `instanceof` call on the class, `op new`,
  `op as from`, and `op instanceof from`, are the class's own, not its
  objects'.
* On each side of a class, initializers are sugar for assignments in that
  side's constructor. The making of an object is one function, the class's
  constructor: each instance variable's initializer, <code>const x =
  <i>expression</i></code>, is the assignment <code>x = <i>expression</i></code>
  at the start of its body, in the order of the declarations, before the body of
  `constructor` (see [instance variables](./classes.md#instance-variables)),
  and likewise for `let`. A `let ?x` without an initializer (and not bound by
  a constructor argument) has as its initializer an empty block, which
  produces `void`, so it starts out holding `void`, as a local `let ?x` does;
  so does a `static let ?k`.
* An argument of `constructor` named like an instance variable is renamed,
  to a name the text does not write (`arg x` for `x`, or `arg x 2` if
  the text writes `#ident("arg x")`, and so on; a keyword argument keeps its
  keyword), and the instance variable is assigned from it at the start of the
  constructor's body, before the initializers. (One with a guard is only assigned
  where its declaration stands; see the next bullet.) So
  `class P { const x; const y = 1; constructor(x) { <i>body</i> } }` has the
  constructor that this would have, with _a_ standing for `arg x`:

  <pre>
  constructor(<i>a</i>) { x = <i>a</i>; y = 1; super(); <i>body</i> }
  </pre>
* A guard on a `const` or `let` instance or static variable stays on its
  [`ClassVar`](./ast/ClassVarAst.md) node as `guard` (a `VarRef`) rather than
  being rewritten away at parse time. Following the general
  [evaluation order](./guards.md#when-a-guard-is-evaluated), each member's guard is
  evaluated where its declaration stands in the initializer phase (in the class
  body's scope, never shadowed by constructor arguments or locals in the AST
  and following the initializer's name rules in text, and required to name an
  [immutable binding](./guards.md#names-in-a-guard)): before its initializer if it
  has one (checking right away before storing), before the assignment from a
  constructor argument named like it, which is made at its declaration's
  position, likewise, or
  (for a `const` member assigned in the constructor body or static block) into
  a hidden local of the constructor's frame checked when the assignment runs
  (with no per-object or per-class storage). A guarded `let` member keeps its
  evaluated guard in its slot so every assignment checks against it. A `void`
  value skips the check for an optional member. Unguarded members incur no check
  and no extra cost.
* A [member class](./classes.md#member-classes) is a slot of each object,
  an instance variable marked `memberClass`, and its making is an
  assignment in the constructor, among the initializers in the text's
  order: `class Inner { ... }` in the body is as `const Inner = class Inner
  { ... }` would be, but under a member class's rules. A static member
  class is likewise a slot among the static variables, and its making an
  assignment in the static constructor, in the text's order among the static
  initializers, before the static block. A method or static method declared `final` is an
  ordinary method, whose name is in the class's `finalMethodNames` or
  `staticFinalMethodNames`.
* A class's static initialization, its static variables' initializers and
  static member classes in the order of the class's text followed by its static
  block (`static { ... }`) if it has one, is one function, the class's static
  constructor, called when the class is made, and when each class under it
  is, on that class's part (see [class
  initialization](./initialization.md#class-initialization)): each initializer,
  <code>static const K = <i>expression</i></code>, is the assignment <code>K =
  <i>expression</i></code> there, and the static block is the block it is, run
  after the initializers (see [static block](./classes.md#static-block)).
* A [class-side reference](./classes.md#class-side-references),
  `class.x` or `class.m(...)`, is the getter call or method call `x.y` or
  `x.m(...)` would be, on a reference to the variable `#ident("class class")`
  (bound, in an object's code, to the class), as is `C.x` or `C.m(...)` on the
  class's name inside its body. Where the class object has no such method, the
  call is resolved, from the class's body, to its private state instead:
  `class.x` is a [`StaticRef`](./ast/StaticRefAst.md) of the static variable
  or static helper function `x`, and `class.m(...)` the call of `op ()` on a
  `StaticRef` of the static helper function `m`. The parser resolves these
  once the class's body is complete (a getter which wins may come later in
  it), so the AST says which each is.
* A class with no `extends` is one with `extends Object`: its
  superclass is the reference `Object`, found as any name is.
* In a class's code, `super(args)` is a node of its own, a
  [`SuperConstruct`](./ast/SuperConstructAst.md), which runs the superclass's
  construction on the object being made, rather than making a new one, with
  its arguments passed as a call's are. `super.x` and `super.m(...)` are the
  getter call and method call on a [`Super`](./ast/SuperAst.md), which call
  the superclass's method with `this` unchanged.
* Every class has a constructor, which calls `super(...)` exactly once on
  every path. A `constructor` which calls no `super(...)` has `super()`
  written in after the initializers, before its body:

  <pre>
  class B extends A { const x = 1; constructor(y) { <i>body</i> } }
  </pre>

  has the constructor that this would have:

  <pre>
  constructor(y) { x = 1; super(); <i>body</i> }
  </pre>

  A class with no `constructor` has one which takes any arguments and
  passes them all to `super(...)`, after the initializers. With _args_ and
  _keywords_ standing for names the text does not write (`new args` and
  `new keywords`, or the same with a number after them), `class B extends A { const x = 1 }` has the constructor that
  this would have:

  <pre>
  constructor(...<i>args</i>, ...: <i>keywords</i>) { x = 1; super(...<i>args</i>, ...: <i>keywords</i>) }
  </pre>

  A class's static constructor runs its static variables' initializers and
  static member classes in text order, then its static block if it has one;
  every class has one, which does nothing if the class has neither.

## Programs and imports

* A [namespace import](./imports.md#imports)'s reference `ns.name` is a
  reference to the variable `ns.name`, which the import binds to the source's
  binding `name`: not a getter call.
* A program's [preludes](./imports.md#the-universal-prelude) are
  imports, the first of its imports.
* A [top-level program](./programs.md#top-level-programs) is a function
  whose arguments are the function it emits its results with and, when it
  runs against a value, that value (`fvi`'s `it`), and in which each
  expression statement _expr_ is a call of the emit function with the
  optional argument <code>?<i>expr</i></code>. The [AST
  page](./ast/from-text.md) gives the shape.
* When a [vat](./vats.md) is made from a program, the program's body becomes the
  vat's **init function**. `vat.init(...)` calls that function with the
  arguments which `init` is given, and the result is the vat's **face**. The
  names which the program uses free stay free, and are bound to the vat's
  [grant](./grant.md#the-grant).
  * With a top-level `fn main`, the init function is the body, ending, in
    place of a result, with a call of `main` with the init function's
    arguments, positional and keyword (a call of `op ()` with a rest and a
    keyword-rest argument's values, its message made as it runs), which
    gives the face.
  * Without one, the init function takes no arguments: it is <code>fn ()
    <i>body</i></code>, whose result is the face.
  * For a top-level program, the init function is <code>fn (:resultFile
    <i>r</i>, :format <i>f</i>, ?:print <i>p</i>) { <i>face</i> }</code>, which
    takes how the results are written. The face's block defines the program's
    body as a function (of the emit function and, if the program runs against a
    value, of it), and the emit function, <code>fn (?<i>v</i>) { if
    (<i>v</i>?) { <i>f</i>.write(<i>r</i>, <i>v</i>, ...: (<i>p</i> ?? {})) }
    }</code>; declares a class, `VatFace`, whose one method, `run`, calls the
    body with the emit function (and the value it is given); and gives a new
    object of that class, the face. The program gets an import of
    `Object`, the class's superclass, from the universal prelude's source,
    unless it imports `Object` itself.

  Arguments which an init function without `main` does not take are an [error of
  `vat.init(...)`](./vats.md#initialization-and-the-face), and
  not of the function.

  The names it adds (such as `vat args`, `vat keywords`, and, for a
  top-level program, `vatResultFile` and `VatFace`) are never names which the
  program uses. Where the program uses such a name, the desugaring adds a number
  to its own. What the desugaring adds is code like the program's own, but for
  the numbers of the `iota`s of what it makes, which are none of the vat's
  sequence (see [sequence
  numbers](../../src/flan-system/skeletons/core/base/Iota.flan#the-systems-own)).
