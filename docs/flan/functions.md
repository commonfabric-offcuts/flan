Functions
=========

A **function** expression makes a new function. The examples before
[argument guards](#argument-guards) bind functions with `const`, and the
first of them gives a result with `=>` in a block, to show functions as the
values they are; the [style guide](./style.md) names a function with a
[function statement](#function-statements), and gives a result with
`return`.

<pre>
fn <i>name</i>(<i>args</i>) <i>block</i>
fn <i>name</i>(<i>args</i>) => <i>expression</i>
fn <i>name</i>(<i>args</i>) => ?<i>operand</i>
</pre>

The name is optional. The arguments a function declares, in parentheses and
separated by commas, are the **positional** ones: the required ones, each a
name; then the optional ones, each `?` and a name (`?x`); and then at most one
rest argument, `...` and a name. After all of
those come the **keyword** arguments (see [keyword
arguments](#keyword-arguments)), in any order: a required one,
<code><i>keyword</i>: <i>name</i></code>, and an optional one,
<code><i>keyword</i>: ?<i>name</i></code>, with the shorthands
<code>:<i>name</i></code> and <code>:?<i>name</i></code> for a keyword which is
the same as the name it binds. Last of all may come a **keyword rest**
argument, <code>...: <i>name</i></code>. A `?` before a name marks what may be
`void`, here an argument a call may omit, and goes before the guard of an
argument which has one (see [guards which allow
`void`](./guards.md#guards-which-allow-void)); a `?` after an operand asks
whether it has a value (see [the `?` operator](./operators.md#the--operator)).
No two argument declarations bind the same name, and no two keyword ones have
the same keyword. The function's name and each name an argument declaration
binds is a [`name`](./grammar.md#productions), as everywhere a name is declared:
an identifier which is not a [reserved word](./grammar.md#reserved-words), or
[<code>#ident("<i>name</i>")</code>](./expressions.md#expressions), which may be
any name. A keyword is a `memberName`, as after a `.`: an identifier, a reserved
word included, or a string, which may be any name (`fn f("a b": x) => x`). In
place of a name, an argument declaration may have the **placeholder** `-` (see
[placeholder arguments](#placeholder-arguments)). Any argument declaration (a
placeholder included) may be followed by an [argument guard](#argument-guards),
<code>:: <i>name</i></code>, or, for an optional argument, <code>::
?<i>name</i></code>. A function is a [keyword form](./blocks.md#keyword-forms),
and its block, or its `=>`, must be on the line of its `)` where a line break
ends a statement. A body marked with a `?`, <code>=> ?<i>operand</i></code>, is
in a position which [accepts `void`](./evaluation.md#producing-void), as a
block's marked result is; the expression after an unmarked `=>` must produce a
value, and it is a runtime error if it does not, unless the function has an
[optional result guard](#optional-result-guards). A function with a block
produces what its block does. Either way, these rules for a `=>` do not apply to
a `return` (see below).

Evaluating a function expression makes a new
[function](../../src/flan-system/skeletons/core/base/Function.flan), an object
with an `iota` of its own (taking the next sequence number), whose name is the
function's name, if it has one. The function closes over the environment the
expression is evaluated in: a call of it evaluates the block, or the expression
after `=>`, in a scope inside that environment, in which each required argument
is bound to the value passed in its place; each optional argument to the value
passed in its place, if the call passes one (if not, a reference to its name
[produces `void`](./evaluation.md#producing-void)); the rest argument, if there
is one, to an array of the positional arguments passed after those (empty if
there are none); each keyword argument to the value passed under its keyword
(with the same rule for an optional one); and the keyword rest argument, if
there is one, to a record of the keyword arguments passed whose keywords the
function does not declare (empty if there are none). The call produces what the
block produces (its `=>` value, or `void` without one), or what the expression
produces. A call with fewer arguments than the function requires, or, with no
rest argument, more than its required and optional arguments together, is a
runtime error, as is a call which passes a keyword argument the function does
not declare (unless it has a keyword rest argument, which takes any keyword), or
leaves out a required keyword argument. A named function is bound to its own
name in that scope too, so that it can call itself; the name is bound nowhere
else, unless the function is a [function statement](#function-statements).

The name of an omitted optional argument is still bound, so a reference to it is
not the error of an unbound variable. The reference produces `void`, which is an
error where a value is required, as for any expression which produces `void`. A
[`void` wrangler](./operators.md#the-void-wrangler) gives it a default
(`x ?? 0`), the [`?` operator](./operators.md#the--operator) tells whether it
was given (`if (x?) { ... }`), and an [optional
argument](./expressions.md#expressions) passes it on, given or not (`f(?x)`).

```console
$ flan
> const add = fn (x, y) => x + y
> add(2, 3)
5
> const fact = fn f(n) => (n <= 1) ? 1 : n * f(n - 1)
> fact(10)
3628800
> const k = 10
> (fn (first, ...rest) { => `${first}, ${rest}, ${k}` })(1, 2, 3)
"1, [2,3], 10"
> add(1)
(entry #7):1:1-6: Function takes 2 arguments; got 1.
> const greet = fn (name, ?greeting) => `${greeting ?? "hello"}, ${name}`
> greet("Flan")
"hello, Flan"
> greet("Flan", "hi")
"hi, Flan"
> greet()
(entry #11):1:1-7: Function takes 1 or 2 arguments; got 0.
> const f = fn (a, ?b, ...rest) => `${a}, ${b?}, ${rest}`
> f(1)
"1, false, []"
> f(1, 2, 3, 4)
"1, true, [3,4]"
```

## Placeholder arguments

An argument declared with the **placeholder** `-` in place of its name
takes what an argument declaration of its form takes, and binds nothing, so
nothing can read it:

* `-`, a required argument, any number of times (`fn (-, -, z) => z`);
* `?-`, an optional argument, which a call may pass or leave out;
* `...-`, the rest argument, which takes and ignores the positional
  arguments passed after the others;
* <code><i>keyword</i>: -</code>, a keyword argument, whose keyword a call
  must pass, and <code><i>keyword</i>: ?-</code>, an optional one, whose
  keyword a call may pass or leave out;
* `...: -` (or `...:-`), the keyword rest argument, which takes and ignores
  any other keywords passed.

A placeholder is not marked `unused` (it binds nothing to be unused) and has no
entry in its function's [doc comment](./doc-comments.md#arguments-and-result);
it may still carry an [argument guard](#argument-guards) (`- ::
Int`, `k: - :: ?String`), checking the value passed without binding it. The
shorthand `:-` (or `:?-`) is not a keyword argument declaration, since it names
no keyword. `-` is a placeholder only in an argument list a function declares: a
`catch`, which binds a name or none (`catch { ... }`), has none, and an
argument passed in a call (`f(-, x)`) is not a placeholder.

The placeholder is how a function expression says that it does not read an
argument its caller passes it, such as the index or key that `forEach`,
`map`, and `filter` pass with each element; a named argument which nothing
reads is an error (see [unused bindings](./declarations.md#unused-bindings)).
A function statement, a method, or a constructor, whose argument names
document what it takes, marks such an argument `unused` instead (see the
[style guide](./style.md)).

```console
$ flan
> [10, 20].map(fn (-, v) => v + 1)
[
  11,
  21
]
> const firstOf = fn (x, ...-) => x
> firstOf(1, 2, 3)
1
> const sized = fn (size: s, ...: -) => s
> sized(size: 4, color: @red)
4
> const maybe = fn (x, ?-, size: ?-) => x
> maybe(1)
1
> maybe(1, 2, size: 3)
1
> const keyed = fn (-, key: -) => @ok
> keyed(1, key: 2)
@ok
> keyed(1)
(entry #11):1:1-8: Function requires the keyword argument `key`.
```

## Keyword arguments

A call passes its **positional** arguments, matched to the declared
positional arguments by place, then its **keyword** arguments, each named
by a keyword and matched to the keyword argument declared for that keyword:
<code><i>keyword</i>: <i>expression</i></code>, or <code><i>keyword</i>:
?<i>operand</i></code>, which leaves the keyword argument out where the operand
produces `void` (as an [optional argument](./expressions.md#expressions)
passed in a call leaves out a positional one). A keyword is written as where
a function declares it: an identifier or a string (`f("a b": 1)`).
<code>:<i>name</i></code> and <code>:?<i>name</i></code> are shorthands for
<code><i>name</i>: <i>name</i></code> and <code><i>name</i>:
?<i>name</i></code>, passing a variable as the keyword argument of its own name.
The keyword arguments come after all the positional ones (spreads included), in
any order among themselves, and are evaluated in the order written, after the
positional ones; no keyword may be given twice. A positional argument after a
keyword argument, or a keyword given twice, is a syntax error.

```console
$ flan
> const box = fn (w, ?h, unit: u, label: ?l) => (
|   `${w} by ${h ?? w} ${u}: ${l ?? "(none)"}`
| )
> box(2, unit: @cm)
"2 by 2 @cm: (none)"
> box(2, 3, label: "door", unit: @in)
"2 by 3 @in: door"
> const unit = @mm
> const label = "tile"
> box(1, :unit, :?label)
"1 by 1 @mm: tile"
> box(1)
(entry #7):1:1-6: Function requires the keyword argument `unit`.
```

A keyword may also be **computed**:
<code>(<i>key</i>): <i>expression</i></code> and
<code>(<i>key</i>): ?<i>operand</i></code> take the keyword from what the
expression in parentheses produces, a `symbol`, or a `string` naming the
keyword, as a [record
literal](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)'s
computed key does. Since the keyword is known only at run time, a computed
keyword may give a keyword which another keyword argument gives too, which is
not an error: as with the spreads below, a later one replaces an earlier one.

```console
$ flan
> const opts = fn (...: more) => more
> const key = @size
> opts((key): 3, ("a b"): 1)
{
  "a b": 1,
  size: 3
}
> opts((key): ?void)
{}
```

Among the keyword arguments, a **keyword spread**, <code>...:
<i>expression</i></code>, gives the entries of the record the expression
produces as keyword arguments, each entry's key the keyword. Spreads and the
other keyword arguments may come in any order, and a keyword given more than
once that way is not an error: as in a [record
literal](../../src/flan-system/skeletons/core/base/Record.flan), a later one
replaces an earlier one. A value which is not a record is converted to one by
[`as`](./operators.md#spreads-and-as), as a record literal's spread is, and one
which does not convert is a runtime error. A keyword rest argument and a keyword
spread together let a function pass on the keyword arguments it does not declare
itself:

```console
$ flan
> const opts = fn (-, ...: more) => more
> opts(1)
{}
> opts(1, b: 2, a: 3)
{
  a: 3,
  b: 2
}
> const box = fn (w, unit: u, label: ?l) => `${w} ${u}: ${l ?? "(none)"}`
> const wrap = fn (w, ...: rest) => box(w, unit: @cm, ...: rest)
> wrap(2)
"2 @cm: (none)"
> wrap(2, label: "lid")
"2 @cm: lid"
> wrap(2, unit: @in)
"2 @in: (none)"
```

Methods take keyword arguments too: a method call's arguments are written
as a function call's are, and each method's description says which
keywords it takes. A keyword which the callee does not take is [an
error](#unknown-keywords-and-keys).

A **`return`** ends a call of the innermost function around it at once: `return`
alone with `void`, <code>return <i>expression</i></code> with the expression's
value, and <code>return ?<i>operand</i></code> with the operand's value, or
`void` where it produces `void`. A value which produces `void` is an error, as
for any argument: a runtime error for `return f()`, where `f` gives no value,
and a [syntax error](./evaluation.md#producing-void) for `return void`.
(`return ?void` is allowed, and means the same as a `return` with no value.)
When a `return` ends a call, what the call produces depends only on that
`return`, and on the function's [result guard](#result-guards) if it has one. An
unmarked `=>`, which must give a value, does not apply then: a call of the
function `fn (x) => x ? (return) : 1` produces `void` where `x` is `true`.

A `return`'s value follows it as a `break`'s does (see
[`while`](./blocks.md#while)), so a `return` followed by a line break returns
`void`, as in JS. (A value on the next line is then an [unreachable
statement](./blocks.md#unreachable-statements), which is a syntax error.) A
`return` refers to the innermost function written around it,
never to one which only calls the function it is in; with no function around it,
it is a syntax error. (A class's [constructor](./classes.md#the-constructor) and
[static block](./classes.md#static-block) count as functions here, but a
`return` in one has no value.) Each call of a function whose body uses `return`
makes the [breaker](../../src/flan-system/skeletons/core/base/Breaker.flan)
which `return` invokes. A call of any other function makes none.

```console
$ flan
> const sign = fn (n) {
|   if (n < 0) { return @negative }
|   if (n == 0) { return @zero }
|   return @positive
| }
> sign(-5)
@negative
> sign(0)
@zero
> sign(7)
@positive
> (fn () { while (true) { return @fromLoop } })()
@fromLoop
> (fn () { return })() ?? @none
@none
> const half = fn (n) { if ((n % 2) != 0) { return }; => n / 2 }
> half(6)
3
> half(7) ?? @odd
@odd
> return 1
(entry #10):1:1: Cannot use `return` outside a function.
```

A named `break` reaches out of a function: a function made inside a
`block` can end it with <code>break <i>name</i> ...</code>, wherever the
function is called from, as long as the `block` is still being evaluated (its
breaker is a value the function closes over). A call after that is the runtime
error of a finished breaker. An unnamed `break` or `continue` does not: its
scope stops at the function's boundary, so in a function with no `while` of its
own around it, it is a syntax error, even when a `while` encloses the
function (see [`while`](./blocks.md#while)).

```console
$ flan
> block k { const f = fn () { break k @out }; f(); => @never }
@out
> const late = block k { => fn () { break k 1 } }
> late()
(entry #2):1:35-43: Cannot `break`: its block has finished.
> while (true) { const stop = fn () { break @done }; stop() }
(entry #4):1:37: Cannot use `break` here: no loop encloses it in this function.
```

## Unknown keywords and keys

A keyword a function or a method does not take is a runtime error, located at
the call, which names every keyword of the call that the callee does not take,
in the order of a record's keys (see
[`KeywordUnknown`](./errors.md#keywordunknown)). This error is the one reported
even where the value of another keyword argument is wrong too. A built-in
function or method next checks each value of the keywords which it takes, in the
same order, and reports the first which is wrong by itself. It then checks for
two values which are wrong only together. Some values are checked only when they
are used, as a data format's `write` checks the styles of a `palette`, and an
error in one is reported after all of the others.

The same holds for a **record of options**, which is any record whose keys must
be among a few which the manual gives: a
[palette](../formats/styled-output.md#palettes), say, or the record of a
[`--tty` option](../tools/terminal-output.md#the---tty-option). All of the keys
which it may not have are reported, in order, before any error in the value of a
key which it may have. Where one such record holds another, as a palette holds
styles, the inner one is a value of the outer one, and is checked by the same
rule in its turn:

```console
$ flan
> import { debug } from core:dataFormats
> debug.write(stdout, 1, palette: { int: { zz: 1 }, nope: {}, also: 5 })
(entry #2):1:1-70: Print option `palette` must be a palette record: Unknown span kinds: `also` and `nope`.
> debug.write(stdout, 1, palette: { int: { bold: 1, zz: 1 } })
(entry #3):1:1-60: Print option `palette` must be a palette record: `style` has unrecognized option `zz`.
```

## Argument guards

Any argument a function, method, or constructor declares (a
[placeholder](#placeholder-arguments) included) may carry an **argument guard**:
`::` followed by a `name`, which names a [guard](./guards.md). The guard of an
optional argument has a `?` before it, <code>:: ?<i>name</i></code> (see [guards
which allow `void`](./guards.md#guards-which-allow-void)).

<pre>
fn f(x :: Int, y :: ?String, ...xs :: Array) { ... }
fn g(from: start :: ?Int, :label :: ?String, ...: opts :: Record) { ... }
fn h(- :: Int, - :: ?String, k: - :: Int) { ... }
</pre>

Each kind of argument declaration takes an argument guard after its name or
placeholder: positional (`x :: Int`, `x :: ?Int`, `unused x :: Int`, `- :: Int`,
`- :: ?Int`), rest (`...xs :: Array`, `...- :: Array`), keyword (`from: start ::
Int`, `from: start :: ?Int`, `:from :: Int`, `:from :: ?Int`, `from: - :: Int`,
`from: - :: ?Int`), and keyword rest (`...: opts :: Record`, `...: - ::
Record`). A `catch`'s name does not take an argument guard.

Argument guards are evaluated **once when the function is constructed**, in
declaration order (followed by the [result guard](#result-guards), if any), and
kept with the function; for a [run](#function-statements) of function and class
statements, they are evaluated once the run is settled, when every name of the
run is bound (or on demand if a class's `extends` expression calls an earlier
function in the run). An unbound or `void` guard fails right then, located at
the guard, even if the function is never called or an optional argument is
omitted; a non-guard value fails only when a value is checked. On each call,
after the passed values are bound and before the body runs, each guarded
argument is checked in declaration order by calling
<code><i>Guard</i>.assertAccepts(<i>value</i>)</code> against the stored guard.
An omitted optional argument is skipped. A failed check throws whatever
`.assertAccepts()` throws (for a class, `NotAccepted`, located at the call like
an argument-count or missing-keyword error). An argument marked `unused` or
written as a placeholder is still checked when it has a guard.

The guard's name is resolved in the scope around the function, not among the
function's own arguments or a function expression's own name: in
`fn f(G, x :: G) { ... }`, `G` after `::` refers to the outer `G`, not the
argument `G`. (A function statement's name is bound in the scope around it.) As
in every [guard](./guards.md#names-in-a-guard), the name must refer to an
immutable binding, never a `let` variable.

```console
$ flan
> fn double(n :: Int) :: Int => n * 2
> double(21)
42
> double("x")
(entry #3):1:1-11: The value must be accepted by `Int`; got a value of class `String`.
> fn greet(name :: String, prefix :: ?String) :: String => (
|   `${prefix ?? "hi"} ${name}`
| )
> greet("Flan")
"hi Flan"
> greet("Flan", "hello")
"hello Flan"
> greet("Flan", 1)
(entry #7):1:1-16: The value must be accepted by `String`; got a value of class `Int`.
> class PositiveInt {
|   public accepts(x) :: Boolean => (x instanceof Int) && (x > 0)
|   public assertAccepts(x) :: void {
|     if (!this.accepts(x)) {
|       throw #core.problem.NotAccepted@1 {
|         className: x.class.name,
|         guardName: @Positive
|       }
|     }
|   }
| }
> const Positive = new PositiveInt()
> fn take(count: n :: Positive) :: Int => n
> take(count: 3)
3
> take(count: -1)
(entry #8):5:7-8:7: The value must be accepted by `Positive`; got a value of class `Int`.
```

## Result guards

A function, method, getter, operator method, or helper function may carry a
**result guard** after its argument list and before its body: `::` followed by
a `name` naming a [guard](./guards.md), where every call gives a value; `::`
followed by `?` and such a `name`, where a call may also produce `void`; or `::
void`, where every call does. A [constructor](./classes.md#the-constructor)
takes no result guard (including `:: void`), because it gives no value.

<pre>
fn f(x :: Int) :: Int => x + 1
fn g(x :: Int) :: String { ... }
fn find(xs :: Array, x) :: ?Int { ... }
fn h(x :: Int) :: void { ... }
const k = fn (x) :: Int => x
</pre>

### Named result guards

With a guard name, the guard is evaluated **once when the function is
constructed** (after its [argument guards](#argument-guards), or once its
[run](#function-statements) is settled) and kept with the function; an unbound
or `void` guard fails right then at the result guard, even if the function is
never called or throws. On each call, every value the function returns --
whether from an `=>` body, a block's final `=>`, or a `return` anywhere in its
body -- is checked once against the stored guard's
<code>.assertAccepts(<i>result</i>)</code> before the call returns it. A failed
check throws whatever `.assertAccepts()` throws (for a class, `NotAccepted`),
located at the result guard inside the function (since a bad result is the
function's own mistake).

The guard's name resolves in the scope around the function, just as an
[argument guard](#argument-guards)'s does: not among the function's own
arguments or a function expression's own name. (A function statement's name is
bound in the scope around it.) As in every
[guard](./guards.md#names-in-a-guard), the name must refer to an immutable binding, never a `let` variable.

Because a named result guard states that the call produces a value, producing
`void` from such a function is an error:

* Where the function gives its result in a form which never has a value, that is
  a syntax error: a bare `return` (with no value), a `return` of `void`, or a
  `=>` of `void`, with a `?` or not (`return ?void`, `=> void`).
* It is also a syntax error where the parse can tell that the function has no
  result: a block body with no `=>` result and no `return`, except for a body
  that plainly throws: a `throw`, in parentheses or not; an unnamed block
  containing one; an `if`/`else`, a
  [conditional](./operators.md#the-conditional-operator), or a `try`, each of
  whose ways throws; or a `try` whose `finally` throws. Other bodies that never
  finish normally (such as a `while` loop, a named `block`, a call to a helper
  that always throws, or a named `break` out of the function) are not exempt.
* Otherwise -- for example, falling off the end of a block that only returns
  in an `if`, or returning `void` via `=> ?x` or `return ?x` -- producing `void`
  is a runtime error, ``Cannot return `void` from this function.``
  ([`VoidResult`](./errors.md#voidresult)), located at the result guard.

```console
$ flan
> fn double(n :: Int) :: Int => n * 2
> double(21)
42
> fn bad(x) :: Int => x
> bad("oops")
(entry #3):1:14-16: The value must be accepted by `Int`; got a value of class `String`.
> fn maybe(flag) :: Int {
|   if (flag) { return 7 }
| }
> maybe(true)
7
> maybe(false)
(entry #5):1:19-21: Cannot return `void` from this function.
> fn f() :: Int { return }
(entry #8):1:17: Cannot use `return` without a value in this function.
> fn g() :: Int { => ?void }
(entry #9):1:17: Cannot use `=>` without a value in this function.
```

### Optional result guards

With a `?` right after the `::`, <code>:: ?<i>name</i></code>, the function may
produce `void` (see [guards which allow
`void`](./guards.md#guards-which-allow-void)). Every value which the function
returns is checked as with a [named result guard](#named-result-guards), by a
guard which is evaluated at the same time and whose name resolves by the same
rules; and `void` is not checked, so producing it is not an error:

* A bare `return` is allowed, and so is a body with no result at all.
* An `=>` body needs no `?` of its own to produce `void`. The one in the result
  guard, right before the body, states already that the function's result may be
  `void`, as the one in `const x :: ?Int = y` does for the value of `y`. A
  second one is allowed, and adds nothing: `fn (x) :: ?Int => x` and `fn (x) ::
  ?Int => ?x` mean the same.
* Within a block, each place which gives a result [needs its
  own](./evaluation.md#producing-void) `?`, as in any function: `return x`, or
  the block's final `=> x`, must give a value, and `return ?x` or `=> ?x` may
  produce `void`.

```console
$ flan
> fn find(xs :: Array, x) :: ?Int {
|   if (xs.length == 0) { return }
|   => ?xs.locate(x)
| }
> find([1, 2, 3], 3)
2
> find([1, 2, 3], 4) ?? "none"
"none"
> find([], 1)?
false
> fn nameOf(user :: Record) :: ?String => user[@name]
> nameOf({ name: "Fern" })
"Fern"
> nameOf({})?
false
> nameOf({ name: 12 })
(entry #5):1:31-36: The value must be accepted by `String`; got a value of class `Int`.
> fn ageOf(user :: Record) :: ?Int { => user[@age] }
> ageOf({})
(entry #9):1:39-48: Cannot use an expression which produces `void` as the result of this block.
> fn markedAgeOf(user :: Record) :: ?Int { => ?user[@age] }
> markedAgeOf({})?
false
```

A function which always produces `void` has the result guard `:: void`, with no
`?`.

### `:: void` results

A function or method may declare `:: void` as its result guard to state that it
always produces `void` and is called for its effect. This is entirely a
parse-time rule (and an [AST-validation](./ast/from-data.md) rule when reading
AST data): because the parse rules out every value, a `:: void` function
translates exactly as one with no result guard, with **no runtime check and no
extra cost**.

* **Allowed:** falling off the end of the body block, a bare `return`, and
  `throw`. The "has no result" rule for named result guards does not apply to
  `:: void`: having no result is the point.
* **Forbidden (syntax errors):** any result expression at the function's own
  level -- an arrow body (`fn f() :: void => ...`) or the body block's final
  `=> ...` -- and any `return` with an expression (`return x`, `return ?x`,
  `return void`, `return ?void`). A `return` or `=>` inside a nested function
  (or a local value block such as `const x = if (c) { => 1 }`) belongs to
  that inner construct and is unaffected.
* **Result position only:** `void` is not an argument guard; writing
  `x :: void` is a syntax error (an optional argument is written `?x`).

```console
$ flan
> let total = 0
> fn add(n :: Int) :: void {
|   if (n <= 0) { return }
|   total += n
| }
> add(3)
> add(-1)
> add(4)
> total
7
> fn f() :: void => 1
(entry #7):1:16: Cannot give a result in this function.
> fn f() :: void { return 1 }
(entry #8):1:18: Cannot return a value from this function.
> fn f(x :: void) {}
(entry #9):1:11: Cannot use `void` as an argument guard: write `?` for an optional argument.
```

## Function statements

A statement which is a named function expression and nothing else (nothing
after it in the statement, and not in parentheses) is a **function
statement**:

<pre>
fn <i>name</i>(<i>args</i>) <i>block</i>
fn <i>name</i>(<i>args</i>) => <i>expression</i>
</pre>

It is not an expression, and yields no result of its own: like a
[`const` declaration](./declarations.md#const-declarations), it binds its name,
to the
function, for the statements after it in its list or block, the result of a
block included. As for a `const`, a statement before it does not see the
name (there is no [hoisting](./differences-from-javascript.md#no-hoisting),
unlike JS's function declarations), a name is declared once per top-level program or block, by a function statement, a
`const`, or a `let`, and a second declaration is a syntax error, and the name
may hide a binding of the
same name outside the block. A function statement is evaluated when its turn
comes, making a new function each time, as a function expression does.

Adjacent function statements (and [class statements](./classes.md)), with no
other statement between them, are a **run**, and a run's definitions are
bound together: each closes over an environment in which every name of the run
is bound, so each can call any of them, in either order, and they can be
mutually recursive (the semantics of `letrec`). A run of one is a function
which can call itself by its name. Every outer and run-scoped
[argument guard](#argument-guards) and [result guard](#result-guards) in the run
(on functions and on classes' constructors, methods, and helper functions) is
evaluated once the run is settled, in run text order, before any class's
static initialization runs -- so `fn f(x :: C)` followed directly by
`class C`, mutually recursive classes with guarded methods, and a class whose
methods name the class itself all work. Anything else between two function or
class statements (a declaration, an assignment, or an expression) ends the
run: a definition in the earlier run does not see the names of the later one,
and outside a run there are no forward references.

Any other `fn` is an expression: one in parentheses, one with something
after it in the statement (as a call), and an anonymous one. `(fn f(x) =>
x)` is a function, bound to no name outside its own body. So `flan --eval
'fn f(x) => x'` prints nothing, since the text is a block without a result
(see [`flan`](../tools/flan.md)), and `flan --eval '(fn f(x) => x)'`
prints the function.

A function with no name is named `(anonymous)`: that is its `.name` (see
[functions](../../src/flan-system/skeletons/core/base/Function.flan)). Its body
binds `(anonymous)` to the function, as a named function's body binds its name,
so an anonymous function can call itself as `#ident("(anonymous)")`, as an
anonymous [class expression](./classes.md#class-expressions)'s code reaches the
class. Its `iota` has no name, so its written form shows its sequence number
(`#Function(10)`).

```console
$ flan
> const fact = fn (n) => (n <= 1) ? 1 : n * #ident("(anonymous)")(n - 1)
> fact(5)
120
```

How deeply calls can nest is bounded: see [the limit on recursion
depth](../limits.md#recursion-depth).

```console
$ flan
> fn isEven(n :: Int) :: Boolean => (n == 0) ? true : isOdd(n - 1)
| fn isOdd(n :: Int) :: Boolean => (n == 0) ? false : isEven(n - 1)
> isEven(10)
true
> isOdd(10)
false
> const start = 100
> { fn add(x :: Int) :: Int => start + x; => add(1) }
101
> twice(2); fn twice(x :: Int) :: Int => x * 2
(entry #6):1:1-5: Unbound variable: `twice`.
> const f = 1; fn f() :: Int => 2
(entry #7):1:17: Cannot declare `f` twice.
```

## Errors

The syntax errors of functions, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot declare the keyword argument `<keyword>` twice.`` -- A
  [function](#functions) declaring two keyword arguments of the same
  keyword. Located at the second one.
* ``Cannot give a result in this function.`` -- A `:: void` function with an
  `=>` body or a body block whose final statement is `=> ...` (including
  `=> ?x`, `=> void`, and `=> ?void`). Located at `=>`.
* ``Cannot give a result guard to a function whose body has no result.`` -- A
  function with a [named result guard](#named-result-guards) whose block body
  has no `=>` result and no `return`, except for a body that plainly throws: a
  `throw`, in parentheses or not; an unnamed block containing one; an
  `if`/`else`, a conditional, or a `try`, each of whose ways throws; or a `try`
  whose `finally` throws. (Other bodies that never finish normally -- a `while`
  loop, a named `block`, a call to a throwing helper, or a named `break` out
  of the function -- are not exempt.) Located at the block's `{`.
* ``Cannot give the keyword argument `<keyword>` twice.`` -- A call with two
  [keyword arguments](#keyword-arguments) of the same keyword, each written
  as a name (a computed keyword is not an error), or such an FVAL1
  [message](../../src/flan-system/skeletons/core/base/Message.flan#fval1-syntax),
  whose arguments are a call's. Located at the second one.
* ``Cannot mark the placeholder argument `-` `unused`: it binds nothing.``
  -- A [placeholder argument](#placeholder-arguments) with the word `unused`
  before it. Located at the word.
* ``Cannot put a positional argument after a keyword argument.`` -- A call
  with a positional argument (an expression, a spread, or an optional
  argument) after one of its [keyword
  arguments](#keyword-arguments), which come after all the
  positional ones. Located at the positional argument.
* ``Cannot put the positional argument `<name>` after a keyword
  argument.`` -- A [function](#functions)'s positional
  argument declared after one of its keyword arguments, which come after all
  the positional ones. Located at the positional argument's name.
* ``Cannot put the required argument `<name>` after an optional one.`` --
  A [function](#functions)'s required argument declared after one of its
  optional arguments: the optional ones come after all the required ones.
  Located at the required argument's name.
* ``Cannot return a value from this function.`` -- A `return` with an
  expression (including `return ?x`, `return void`, and `return ?void`) inside
  a `:: void` function. Located at `return`.
* ``Cannot use `return` outside a function.`` -- A `return` with no
  [function](#functions) around it, in its body. Located at the
  word.
* ``Cannot use `return` without a value in this function.`` -- A bare
  `return`, or one of `void` (`return void`, `return ?void`), inside a function
  with a [named result guard](#named-result-guards). Located at `return`.
* ``Cannot use `=>` without a value in this function.`` -- A `=>` of `void`
  (`=> void`, `=> ?void`), as the body of a function with a [named result
  guard](#named-result-guards) or as the final statement of its body block.
  Located at `=>`.
* ``Cannot use `?` before the name of an argument which has a guard: write it
  before the guard, right after the `::`.`` -- A `?` before the name, or the
  placeholder, of a declared argument with a
  [guard](./guards.md#guards-which-allow-void), whether or not there is one in
  the guard (`fn f(?x :: Int) {}`, `fn f(k: ?x :: ?Int) {}`). Located at the `?`
  before the name.
* ``Cannot use `?` in the guard of a rest argument, which is never `void`.`` --
  A `?` right after the `::` of a rest argument or a keyword rest argument
  (`fn f(...xs :: ?Array) {}`). Located at the `?`.
* ``Cannot use `void` after `?` in an argument guard: write `?` before the
  argument's name, and no guard, for an optional argument of any value.`` --
  `:: ?void` on a declared argument (`fn f(x :: ?void) {}`). Located at `void`.
* ``Cannot use `void` after `?` in a result guard: write `:: void` for a
  function which has no result.`` -- A function declared `:: ?void`. Located at
  `void`.
* ``Cannot use `void` as an argument guard: write `?` for an optional
  argument.`` -- `:: void` on a declared argument (`fn f(x :: void) {}`).
  Located at `void`.
