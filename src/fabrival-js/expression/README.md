@this/expression
================

`Expression`: parsing and evaluation of expressions in an `Environment`, an
immutable set of bindings of variable names to values. An expression's base is
a variable (an identifier the environment must bind), a literal (a value in
the `fvi` language syntax, which is FVAL1's plus the broad tag forms FVAL1
refuses, with no format prefix), or a parenthesized expression, followed by
accessor steps; `freeVariables` lists the names an expression refers to.
The syntax is a base of member forms (`.name`, `.name(args)`, with `name` an
identifier or a string) plus operator forms defined by rewriting into it:
`a[k]` is `a."[]"(k)`, and the evaluator treats it exactly so. The
literals are read by `LangValueParser` (private), a subclass of
`@this/parser`'s `BaseValueParser` that admits every tag the base reads.

## References

* The manual's `docs/manual/language/expressions.md`: the expression syntax and
  evaluation rules this package implements.
