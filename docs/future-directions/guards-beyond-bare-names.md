Guards beyond bare argument, result, and declaration names
==========================================================

Today [argument guards](../flan/functions.md#argument-guards),
[`const`](../flan/declarations.md#const-declarations) and
[`let`](../flan/declarations.md#let-declarations-and-assignments) declarations,
and [class members](../flan/classes.md#instance-variables) (`const` and `let`,
instance and static) take a bare guard name after `::`, with a
[`?`](../flan/guards.md#guards-which-allow-void) before it for what may be
`void`, and so do [guard checks](../flan/guards.md#guard-checks) within an
expression. [Result guards](../flan/functions.md#result-guards) take the same or
`void` (`fn f(x :: Int, - :: String, from: start :: ?Int, ...xs :: Array, ...:
opts :: Record) :: Int => x`, `fn find(xs :: Array, x) :: ?Int { ... }`, `fn
log(x :: String) :: void { ... }`, `const n :: Int = 1`, `let s :: ?String`,
`const x :: Int`, `let n :: Int = 0`, `f(x :: Int)`). The rest of the manual's
[type notation](../development/documentation-guidelines.md#form) (named "type"
for programmer familiarity and precedent with TypeScript, even as it is meant to
grow into Flan's guards) is documentation notation, not Flan syntax:

* **Guard expressions**: literal guards (`true`, `@light`), unions (`Int |
  String`), array element guards (`[...Int]`), namespace
  references (`base.Int`), and other compound guard expressions.
* **Other positions**: catch names (every variable and member declaration form
  takes a guard).

The reason to build this in steps: checking bare names on arguments, results,
declarations, class members, and expressions (and `:: void` at parse time on
results) exercises the [guard
protocol](../../src/flan-system/skeletons/core/base/Class.flan#the-guard-protocol)
and the AST and error design without committing yet to guard-expression syntax
or how compound guards are constructed and cached.

Decided so far: every value guard checks its value through the guard protocol
(`.accepts()` and `.assertAccepts()`), `:: void` on results is enforced at
parse time with no runtime check, `::` is the delimiter everywhere a guard is
written, a `?` right after the `::` applies to the whole of the guard expression
after it (an argument declared `x :: ?Int | String` is an `Int`, a `String`, or
`void`), a guard check mixes with no operator outside parentheses (so that a
guard may have operators of its own), and argument and result guards are
evaluated once per function construction (or once a run settles, or at the end of
the static declaration phase for static-member-scoped static method/helper
guards).

Open: the syntax and evaluation rules for compound guard expressions (and how
they distinguish `|` from bitwise OR and `[...G]` from an array spread);
recording the true interleaved member order in
[`ClassAst`](../flan/ast/ClassAst.md) if guard expressions ever become effectful
(today `ClassAst` groups members by kind and evaluates outer/run guards in
fixed field order, which only affects error order for pure name lookups); and
how declaration failures are reported.
