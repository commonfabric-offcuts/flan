@this/expression
================

`Expression`: parsing and evaluation of expressions in an `Environment`, an
immutable set of bindings of variable names to values. An expression's base is
a variable (an identifier the environment must bind), a literal (any value in
FVAL syntax, with no format prefix), or a parenthesized expression, followed
by accessor steps; `freeVariables` lists the names an expression refers to.

## References

* The manual's `docs/manual/language/expressions.md`: the expression syntax and
  evaluation rules this package implements.
