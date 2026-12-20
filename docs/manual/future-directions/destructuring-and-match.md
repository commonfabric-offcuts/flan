Destructuring and `match`
=========================

Taking a value apart by its shape, in place of a run of lookups and tests.
Much Flan code unpacks a record one key at a time, tests a caught error's
problem by its tag and then reads the payload's fields, and branches on
`instanceof Record` and the like. Two forms would fit Flan's syntax:

* **Destructuring**, with record and array patterns which mirror the
  [record
  shorthand](../../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  and its `?`, in declarations (`const { :program, ?prelude } = opts`,
  `const [first, second] = pair`), and in `catch`, where a pattern would also
  choose which errors are caught (`catch (#core.problem.Exited@1 { :status })`).
* **A `match` expression**, choosing among cases by pattern: literals,
  symbols, a pickle's tag with patterns for its payload
  (`#core.problem.UnboundVariable@1 { :reference }`), a class, as
  `instanceof` tests one, and `void`. It would replace chains of `if` and
  `else` over `instanceof` and tag tests, and could be checked for covering
  every case.

The reason to consider it early: both change the
[AST](../flan/ast/README.md), and so a [bytecode](./bytecode.md), and both
change how system Flan and `core:` are written, which grow meanwhile.

Decided so far: nothing beyond the direction. The examples are not settled
spellings.

Open: the spellings; which positions take a pattern (arguments among
them); what a value which matches no pattern gives (an error, or `void`),
and whether a `match` must cover every case; and which comparison a
literal pattern uses, since `==` between values of two types is an error.
