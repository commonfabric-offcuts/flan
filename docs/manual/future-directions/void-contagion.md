Void contagion
==============

"Void contagion" is a `void` mooting the expression it is in: the whole
expression evaluates to `void`. In its general form it applies nearly
everywhere: in a call `foo(x, y, z)`, a `y` that produced `void` would
stop the call before `z` is evaluated, and the whole call would produce
`void`.

Flan has no void contagion. A `void` is accepted only where a position
[accepts `void`](../flan/evaluation.md#producing-void), explicitly, and is
an error anywhere a value is required. The [bracket
form](../flan/expressions.md) shows the consequence: it produces `void` for
a missing key, which a `??` after it accepts, but only the last bracket
form of a chain stands before the `??`, so `x[a][b] ?? d` fails on a
missing `a` (whose `void` is the receiver of `[b]`) and gives `d` for a
missing `b`.

JavaScript's optional chaining is a narrow, opt-in form of void
contagion, with `null` and `undefined` in the place of `void`:

* `?.` (and `?.[`, `?.(`) is written per link. A link is lenient only
  where it is written, and later links don't inherit it: with `x = [1]`,
  `x?.[0][1][2]` throws, because `x` is not nullish, `x?.[0][1]` is
  `undefined` by JavaScript's ordinary reading of a missing property, and
  the `[2]` after it has no `?.`.
* When the value before a `?.` is nullish, the rest of the chain is
  skipped, and the chain produces `undefined`: `a?.b.c` is `undefined`
  for a nullish `a`, with no error at `.c`. That is the contagion, bounded
  to one chain.

Decided so far: any void contagion in Flan would be opt-in only, written
where it applies, never a general rule. And accepting a `void` *result* (as
`??` does of a bracket form's) is not to be conflated with allowing a `void`
*operand* (as JavaScript's short-circuit does, in effect).

Open: whether Flan should have an opt-in form of void contagion at all, and
how it is written. The current thinking is a marked form of parentheses
meaning "void contagion within", for example (not a settled spelling)
`?(foo(x, y, z))`: inside it, a `void` anywhere moots the whole
parenthesized expression, which produces `void`. So `?(x[a][b]) ?? d` would
give `d` for a missing `a` too. Much is left to define, notably the inner
boundaries where the contagion loses force (nested functions, and likely
blocks, among others).
