@this/expression
================

`Expression`: parsing and evaluation of expressions in an `Environment`, an
immutable set of bindings of variable names to values. An expression's base is
a variable (an identifier the environment must bind), a literal (a value in
the `fvi` language syntax, which is FVAL1's plus the broad tag forms FVAL1
refuses, with no format prefix), a construction (a compound literal with
parenthesized expressions, `Part`s, at some of its value positions, built
anew by each evaluation), or a parenthesized expression, followed by
accessor steps; `freeVariables` lists the names an expression refers to.
The syntax is a base of member forms (`.name`, `.name(args)`, with `name` an
identifier or a string) plus operator forms defined by rewriting into it:
`a[k]` is `a."[]"(k)`, and the evaluator treats it exactly so. The
literals are read by `LangValueParser` (private), a subclass of
`@this/parser`'s `BaseValueParser` that admits every tag the base reads and
fills its part hooks: it reads a part's expression and makes a
`Construction` (private) of a literal with parts. A literal with none is a
value, as the base makes it.

## References

* The manual's `docs/manual/fvi-lang/README.md`: the expression syntax and
  evaluation rules this package implements.
