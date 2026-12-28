Guards
======

A **guard** is an object which decides what values may be used somewhere.
Written after `::` where a name is declared, where a function's result is, or
after an expression, it states a rule for the value there, and the rule is
enforced: a value which the guard does not accept is never bound, returned, or
passed on, and the program fails at that point instead.

```scala
import { from, oneOf } from core:guards

const Mode     = oneOf(@light, @dark, name: @Mode)
const Positive = from(fn (n) => (n instanceof Int) && (n > 0), name: @Positive)

fn describe(width :: Positive, mode :: Mode) :: String => `${width}, ${mode}`
```

Any object can be a guard, by having the two methods of the [guard
protocol](../../src/flan-system/skeletons/core/base/Class.flan#the-guard-protocol):
`.accepts()`, which returns whether the guard accepts a value, and
`.assertAccepts()`, which throws an error if it does not. These are guards:

* Every [class](../../src/flan-system/skeletons/core/base/Class.flan), which
  accepts its instances: `Int`, `String`, or a class the program defines.
* What the functions of
  [`core:guards`](../../src/flan-system/skeletons/core/guards.flan) make: guards
  for exact values, unions, the elements of an array, or anything which a
  function can test.
* Any other object with the two methods, of a class the program defines.

A guard accepts a value as it is, or throws. It never changes the value:
converting one is what the [coercion
operator](./operators.md#the-coercion-operator-as) `as` is for.

## Where a guard is written

Each of these takes a guard, written `::` and a name:

* An [argument guard](./functions.md#argument-guards), on an argument of a
  function, method, or constructor: `fn f(x :: Int)`.
* A [result guard](./functions.md#result-guards), on the result of a function or
  method: `fn f() :: Int`. In its place, [`::
  void`](./functions.md#-void-results) states that there is no result, which is
  not a guard but a rule for the parser.
* A **declaration guard**, on a
  [`const`](./declarations.md#const-declarations) or
  [`let`](./declarations.md#let-declarations-and-assignments) declaration
  (`const x :: Int = 1`), or on a class's
  [instance variable](./classes.md#instance-variables) or
  [static variable](./classes.md#static-variables). A guard on a `let` checks
  every later assignment too.
* A [guard check](#guard-checks), on the value of an expression:
  `foo.bar(baz.florp() :: String)`.

Where what has the guard may be `void` instead of a value, the guard has a
[`?`](#guards-which-allow-void) before it.

## Guard checks

A **guard check**, <code><i>expr</i> :: <i>guard</i></code>, checks a value in
the middle of an expression. If the guard accepts the value of the expression
before the `::`, that value is also the value of the guard check. Otherwise, the
guard's `.assertAccepts()` throws an error. So a guard check can state what a
value is without binding it to a name. As a statement by itself, it is an
assertion.

What is checked is an expression with no operator, such as a variable, a call,
or a literal (`-1` being one), or any expression in parentheses. The guard check
is an expression itself, and goes wherever one does. With an operator on either
side, [parentheses](./operators.md#guard-checks-and-operators) say what it
applies to. A `::` after the name in a shorthand (`f(:x :: Int)`, `{ :x :: Int
}`) is a syntax error: write `f(x: x :: Int)`.

```console
$ flan
> import { from } from core:guards
> const Even = from(fn (n) => (n % 2) == 0, name: @Even)
> [1 :: Int, (1 + 1) :: Even]
[
  1,
  2
]
> const half = (6 :: Even) / 2
> half
3
> "abcd"[half :: Even]
(entry #6):1:8-19: The value must be accepted by `Even`; got a value of class `Int`.
> half :: Int
3
```

If the guard does not accept the value, the error is located at the guard check
as a whole. An error which a guard of the program's own throws is located where
the guard throws it.

## Guards which allow `void`

A `?` right after the `::` states that what has the guard may be `void`: the
guard checks a value as it would without the `?`, and `void` is not checked.
The `?` applies to the whole of the guard after it.

* `fn f(x :: ?Int)`, `fn f(- :: ?Int)`, `fn f(k: x :: ?Int)`, and `fn f(:label
  :: ?Int)`: an [optional argument](./functions.md#functions), which a call may
  omit.
* `const x :: ?Int = y`, `let x :: ?Int = y`, and `let x :: ?Int`: an [optional
  declaration](./declarations.md#const-declarations), and likewise a class's
  instance or static variable. As the mark is for what the name is bound to, the
  expression after the `=` has no `?` of its own.
* `fn f() :: ?Int`: a function which may produce `void` (see [optional result
  guards](./functions.md#optional-result-guards)).
* `x :: ?Int`, within an expression: a guard check which produces what `x` does,
  `void` included. The `?` does not mark the place which the guard check is in.
  Whether that place accepts a `void` depends on the place, as for [any other
  expression](./evaluation.md#producing-void): `(find(xs) :: ?Int) ?? 0`, or
  `f(?(find(xs) :: ?Int))`. Without the `?`, an `x` which produces `void` is an
  error, located at `x`.

An argument or a declaration with no guard has its `?` before its name instead:
`?x`, `?-`, `k: ?x`, `:?label`, `const ?x = y`, `let ?x`. The two mean the same
but for the guard, and only one of them is ever right: a `?` before a name which
has a guard is a syntax error, whether the guard has one too (`?x :: ?Int`) or
not (`?x :: Int`).

Two more things are syntax errors. The guard of a rest argument (`...xs ::
Array`, `...: opts :: Record`) takes no `?`, since a rest argument is never
`void`. And `void` is not a guard, so there is no `:: ?void`, nor an `x :: void`
within an expression.

```console
$ flan
> fn area(w :: Int, h :: ?Int) :: Int => w * (h ?? w)
> area(3)
9
> area(3, 4)
12
> area(3, "4")
(entry #4):1:1-12: The value must be accepted by `Int`; got a value of class `String`.
> let last :: ?Int
> last?
false
> last = 5
> last
5
> fn f(?x :: Int) => x?
(entry #9):1:6: Cannot use `?` before the name of an argument which has a guard: write it before the guard, right after the `::`.
```

## Names in a guard

Every name written in a guard must refer to an **immutable binding**:

* a `const` (in a block, at the top level, or in a module);
* an import's name;
* a function statement's or class statement's name;
* an argument or a `catch` name;
* a name the environment binds (`Int`, `String`, ...);
* inside a class, a `const` instance or static variable, a helper function, or
  a member class.

It may not refer to a mutable
[`let`](./declarations.md#let-declarations-and-assignments) variable of any kind
(in a block, at the top level, or as a class's instance or static variable):
that is a preparation-time error, ``Cannot use `<name>` as a guard: it is a
`let` variable.`` ([`MutableGuard`](./errors.md#mutableguard)), reported before
any of the program runs. Since a guard's binding can never change, a guard has
the same value whenever it is evaluated.

## When a guard is evaluated

Guards are evaluated in the program's **text order**, and each check is made
when the value exists:

* On a `const` or `let` declaration, the guard is evaluated once just before
  the initializer and checked against the initializer's value (and, for `let`,
  against every later assignment).
* On a `const` or `let` [class member](./classes.md#instance-variables)
  (instance or static), the guard is evaluated where the declaration stands in
  the initialization phase (before the member's initializer, if it has one),
  and checked when each value exists -- right away for an initializer or a
  constructor argument named like the member, at the assignment in the
  constructor body or static block, and (for `let` members) on every later
  assignment by the class's code.
* On a standalone function expression's
  [arguments](./functions.md#argument-guards) and
  [result](./functions.md#result-guards), the guards are evaluated once when
  the function is constructed (argument guards in declaration order, then the
  result guard) and kept with the function; each call checks against those
  stored guards. On a standalone class expression, its outer argument and
  result guards (on its constructor, methods, and helper functions) are
  evaluated when the class is made, before its static initialization runs.
* In a [run](./functions.md#function-statements) of adjacent function and class
  statements, all outer and run-scoped argument and result guards (on functions
  and on classes' constructors, methods, and helper functions) are resolved
  once the run is settled (in run text order, before any class's static
  initialization runs). On any class's static methods and static helper
  functions, guards naming that class's own `static const` variables or static
  member classes are evaluated once per class part at the end of the static
  declaration phase, just before the static block.
* In a [guard check](#guard-checks), the expression is evaluated, then the
  guard, whether or not there is a value to check, and then the value is
  checked: each time the guard check is evaluated.

## Where guards come from

Guards, and the word, come from the [E
language](http://www.erights.org/elang/guarding/index.html), whose site puts
them under the heading "Soft Type Checking". An E guard is an object too, stands
in the same places (`def title :String := "abc"`), and is checked at run time.
E's tutorial, [_E in a
Walnut_](http://web.archive.org/web/20151208204557/http://wiki.erights.org/wiki/Walnut/Ordinary_Programming),
describes guards as performing "many of the functions usually thought of as type
checking", and yet "so flexible, they also work as concise assertions". Both
hold for Flan's.

In one respect Flan's guards do less. An E guard
[coerces](http://web.archive.org/web/20160104000056/http://wiki.erights.org/wiki/Guard):
its method `coerce()` returns a value which satisfies the guard, and that value,
which may differ from the one given, is what is bound. A Flan guard only accepts
or throws, so what is bound is always the value which was given.

## Guards and type predicates

A **type predicate** is a test for membership in a type, as `x instanceof Int`
is. It is more strictly defined than a guard: a type is a set of values, so
whether a value is in it depends on nothing but the value, and is the same
wherever and whenever it is tested.

Every type predicate can be a guard. A class is the guard of its own instances,
and [`from()`](../../src/flan-system/skeletons/core/guards.flan#functions) makes
a guard of any function which returns a `Boolean`. But a guard need not be a
type predicate. The guard protocol has no rule about what a guard consults, so
whether it accepts a value may depend on more than the value, such as a limit
which changes as the program runs:

```console
$ flan
> import { from } from core:guards
> let limit = 10
> const WithinLimit = from(
|   fn (n) => (n instanceof Int) && (n <= limit),
|   name: @WithinLimit
| )
> fn reserve(n :: WithinLimit) => n
> reserve(8)
8
> limit = 5
> reserve(8)
(entry #7):1:1-10: The value must be accepted by `WithinLimit`; got a value of class `Int`.
```

So `n :: WithinLimit` does not state that `n` is of some type. It states that
the guard accepted the value when it was bound. For a guard which is a type
predicate, such as a class, the two come to the same thing, since what it
accepts once it always accepts.

## Guards and proof

In some languages, what is declared about a value must be proved before the
program runs. That is the rule of a static type system. In some, types can even
state arbitrary properties, and a program must come with their proofs. Such a
language gives a strong assurance, at a price: a program which is correct, but
which the checker cannot prove to be, does not run, and a property which it has
no way to prove cannot be declared.

Flan does not make that trade. It is better to prove a guard's rule before the
program runs than to check it during the run, since a check which is proved
never to fail need not be made, and a mistake is better found early. The intent
is for an implementation of Flan to prove as much of what a program's guards
declare as it can. But proof is not a condition for writing a guard. Neither the
syntax of guards nor what they mean is limited to what can be proved ahead of
time. A guard whose rule is not proved is checked at run time, and means the
same either way.

Today, every guard is checked at run time. All that is checked before the
program runs is that the names in guards refer to immutable bindings, and that a
function declared `:: void` has no result.
