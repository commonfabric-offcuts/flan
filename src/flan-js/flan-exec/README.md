@this/flan-exec
===============

Flan's evaluation, of the AST of `@this/flan-ast`. A vat is the only way in:
a `Vat` prepares a parsed program or expression for evaluation in it (with
the private `FlanRuntime`), and gives the environments it is evaluated in,
made from its global environment. `prepareTopLevelProgram()` makes a
`PreparedTopLevelProgram`, whose `run(env, onResult, item)` runs
the program as a call of it would (binding its emit function and its item,
and taking no `iota` of its own), handing each result the program emits to
`onResult` (none for one which produces `void`, nor for a declaration); and
`prepareExpression()` makes a `PreparedExpression`, whose `evaluate(env)`
requires the expression to produce a value and whose `evaluateElseNull(env)`
returns `null` for one which produces none, as the top level of a program
allows. Preparing translates the AST, once, into internal objects which
carry the behavior, one for each node: the private `Translator` makes a
`CallExec` for a `Call` whose message is known as written (an `ApplyExec` or a
`SendExec` for any other), a `VarRefExec` for a `VarRef`, and so on (all
private), each evaluating its own part, polymorphically. Only the `Translator`
distinguishes nodes by their `kind`, and it determines from a node's position
what the node's value is used for. `MethodCaller`, which `CallExec`,
`ApplyExec`, and `SendExec` share, is where a method's name becomes the member
of a value's model protocol that it calls. An `Environment` (private; a vat's
`globalEnvironment` is one, as is each made from it with `with()` and the like)
is an immutable set of bindings of names to values (or to `void`, as an omitted
optional argument is bound, or to a `Cell`, the mutable box a `let` makes, which
every environment made from that one shares, closures included, so that each
sees what an assignment, a `VarSetExec`, gives it), with nothing of Flan's
syntax in it, and the `IotaFactory` of the vat it is of, if any, which a
`BreakerExec` makes its breaker's `iota` with, and a `FunctionExec` its
function's (a `FuncsExec`, for a block's `funcs`, makes its functions with
`FunctionExec`s and then binds them all, closing each over the environment which
binds them: `letrec`). An `ImportSources` is an import resolution: what each
source a program imports from resolves to, a record per source, with the
intrinsics a program is prepared with, the host's facilities (print sinks, byte
source, file opener, terminal facility, vat maker, debugger flag), and any data
or mock entries in its grant. It depends on no vat. `StandardImports.of()` makes
the standard one from a host's facilities (`stdout`, `stderr`, `stdin`,
`fileSystem`, `terminal`, `vats`, `debugger`, `args`, `argv`, `env`), which
`fvi` and `flan` both use. A `Vat` is handed only a resolution, with no default
(the least one is `ImportSources.CORE`, which has only the `core:` sources). It
makes its own intrinsics (whose `iota()` and `exit` are the vat's own) and then
its own built-in grant objects from the resolution's facilities (via
`@this/std-builtins`' `BuiltIns.makeObjects()`), all taking the first `iota`s of
the vat's `IotaFactory`, before any program runs. It has the `IotaFactory` that
gives the `iota`s made in it their sequence numbers, and its global environment,
which binds no names. A program takes the grant through the names it uses free (see
`Vat#environmentFor()` and `VatMains`). A host catches what the vat's `exit`
throws at the program's top: `Vat#exitStatusOf()` gives
the status it carries, and `Vat#finish()` finishes the exit breaker when the
program ends. `Vat.problemOf()` gives the problem of an error which a host
encountered outside any program's evaluation (in its own reading of input, say),
as a program would be given it.

This package does not depend on `@this/flan-parse`: what it evaluates is an
AST, however it was made.

## References

* The manual's `docs/flan/README.md`: the evaluation rules this
  package implements.
* The manual's `docs/flan/vats.md`, `docs/flan/grant.md`, and
  `docs/flan/values.md`: vats, the global environment, and identity-bearing
  objects, which `Vat` implements.
* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion `Vat` takes, a thread of
  control and the objects made in it.
* `docs/development/implementation-notes.md`, "Flan's parsed form and its
  evaluation".
