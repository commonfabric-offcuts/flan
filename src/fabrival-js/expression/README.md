@this/expression
================

`FlanParser`: the parsing of Flan text, `parseProgram()` for a statement
list and `parseExpression()` for one expression (by the private
`LanguageParser`, which extends `LanguageValueParser`); `Expression`:
evaluation of expressions in an `Environment`, an
immutable set of bindings of variable names to values; `Program`, a parsed
statement list, each statement an `Expression` or a `const` declaration (a
`Declaration`, private, with a `name` and the `expression` whose value the
name is bound to): `FlanParser.parseProgram()` reads one, `freeVariables`
lists the
names its environment must bind (those a statement refers to with no
declaration before it, scoping being lexical), and `results(env)` evaluates
the statements in order, yielding each expression's result (`null` for one
which produces no value) and nothing for a declaration, whose name is bound
for the statements after it by threading the environment from statement to
statement; and `Vat`, which makes
the standard global environment (the bindings of the built-in objects, from
`@this/std-core`'s `BuiltIns`, the streams `stdout` and `stderr` among them
where its constructor is given their ports) and has the `IotaFactory` that
gives the `iota`s made in it their sequence numbers. `evaluate()` requires the expression to produce a
value; `evaluateElseNull()` returns `null` for an expression which produces
none, as the top level of a program allows. An
expression is a variable (a name the environment must bind, written as an
identifier or as `#ident("<name>")`), a literal
(a value in Flan, which is FVAL1's plus the broad tag forms FVAL1 cannot carry,
with no format prefix), a construction (a compound literal with expressions,
`Part`s, at some of its positions, or with `void` entries or `Spread` entries,
built anew by each evaluation), or a parenthesized expression; or an
expression followed by a getter call, a method call, a bracket form, or a call
(each an `Access`, private), which applies to that expression's value; or a
prefix operator, `!`, `~`, `+`, or `-`, and the expression after it; or a
`void` wrangler (a `VoidWrangler`, private), two or more of those with a `??`
between each and the next, which produces what the first of them to produce a
value does;
`freeVariables` lists the names an expression refers to. The syntax is the
method call (`.name(args)`, with `name` an identifier or a string and each
argument an expression) plus the forms defined by rewriting into it, which the
runtime treats exactly so, each as a call of its method: the getter call
`a.name` is `a."get name"()`; `a[k]` is `a."op []"(k)`, its key read and evaluated as
the one argument of that method call; `f(x)` is `f."op ()"(x)`, the method
an object which is a function has; and a prefix operator's form, such as
`!a`, is a call of the method `op` and the operator, `(a)."op !"()`, which
the parser makes as written out. An argument that is anything
but a literal is a `Part` (private) of the `Access`, as an expression in a
construction is. The literals are read by `LanguageValueParser` (private), a
subclass of
`@this/fval-syntax`'s `BaseValueParser` that admits every tag the base reads but
an unquoted instance tag that is a single identifier with no version, and fills
its hooks for what Flan admits beyond FVAL1: it reads the expression at each
value position (an element, a record value, a hole count) where the base reads
no literal value, and what is applied to a literal value there, the part in a
key
or tag position, the `void` entry, and the spread entry, and makes a
`Construction` (private) of a literal with any of them. A literal with none is
a value, as the base makes it. Its tokenizer is `StatementTokenizer` (private),
`@this/fval-syntax`'s `ValueTokenizer` with Flan's `...`, `??`, `=`, comparison
operators, and prefix operators (a `+` or `-` being one only where it is not
directly before a number, whose sign it is otherwise), and a line mode, in
which a
line break outside every delimiter and comment ends the text, as it ends a
statement of a list; the FVAL1 reader's tokenizer has none of those.

## References

* The manual's `docs/manual/flan/README.md`: the expression syntax and
  evaluation rules this package implements.
* The manual's `docs/manual/runtime/README.md`: vats, the standard global
  environment, and identity-bearing objects, which `Vat` implements.
