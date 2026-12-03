@this/flan-exec
===============

Flan's evaluation, of the AST of `@this/flan-ast`. `FlanRuntime` prepares a
parsed program or expression for evaluation: `prepareStatementSequence()`
makes a `PreparedStatementSequence`, whose `results(env)` evaluates the
statements in order,
yielding each expression's result (`null` for one which produces `void`)
and nothing for a declaration, whose name is bound for the statements after
it by threading the environment from statement to statement; and
`prepareExpression()` makes a `PreparedExpression`, whose `evaluate(env)`
requires the expression to produce a value and whose `evaluateElseNull(env)`
returns `null` for one which produces none, as the top level of a program
allows. Preparing translates the AST, once, into internal objects which
carry the behavior, one for each node: the private `Translator`, the one
place which tells nodes apart by their `kind` and says from where a node
stands what its value is for, makes a `CallExec` for a `Call`, an
`ApplyExec` for an `Apply`, a `VarRefExec` for a `VarRef`, and so on (all
private), each evaluating its own part, polymorphically.
`MethodCaller`, which `CallExec` and `ApplyExec` share, is where a method's
name becomes the member of a value's model protocol that it calls.
An `Environment` is an immutable set of bindings of names to values (or to
`void`, as an omitted optional parameter is bound, or to a `Variable`, the
mutable cell a `let` makes, which every environment made from that one
shares, closures included, so that each sees what an assignment, a
`VarSetExec`, gives it), with nothing of Flan's syntax in it, and the
`IotaFactory` of the vat it is of, if any, which a `BreakerExec` makes its
breaker's `iota` with, and a `FunctionExec` its function's (a `FunctionDefsExec`, for a run of function
statements, makes its functions with `FunctionExec`s and then binds them
all, closing each over the environment which binds them: `letrec`). `Vat`
makes the
standard global environment (the bindings of the built-in objects, from
`@this/std-core`'s `BuiltIns`, the streams `stdout` and `stderr` among them
where its constructor is given their print sinks, and the exit breaker
`exit` where it is asked for one), of itself, and has the `IotaFactory` that
gives the `iota`s made in it their sequence numbers. A host which asks for
`exit` catches its escape at the program's top: `Vat#exitStatusOf()` gives
the status an escape by it carries, and `Vat#finish()` finishes it when the
program ends.

This package does not depend on `@this/flan-parse`: what it evaluates is an
AST, however it was made.

## References

* The manual's `docs/manual/flan/README.md`: the evaluation rules this
  package implements.
* The manual's `docs/manual/runtime/README.md`: vats, the standard global
  environment, and identity-bearing objects, which `Vat` implements.
* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion `Vat` takes, a thread of
  control and the objects made in it.
* `docs/development/implementation-notes.md`, "Flan's parsed form and its
  evaluation".
