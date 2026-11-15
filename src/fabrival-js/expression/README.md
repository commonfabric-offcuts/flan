@this/expression
================

`Expression`: parsing and evaluation of expressions in an `Environment`, an
immutable set of bindings of variable names to values. An expression's base is a
variable (an identifier the environment must bind), a literal (a value in Flan,
which is FVAL1's plus the broad tag forms FVAL1 cannot carry, with no format
prefix), a construction (a compound literal with parenthesized expressions,
`Part`s, at some of its value positions, built anew by each evaluation), or a
parenthesized expression, followed by accessor steps; `freeVariables` lists the
names an expression refers to. The syntax is a base of member forms (`.name`,
`.name(args)`, with `name` an identifier or a string) plus operator forms
defined by rewriting into it: `a[k]` is `a."[]"(k)`, and the runtime treats it
exactly so. The literals are read by `LangValueParser` (private), a subclass of
`@this/parser`'s `BaseValueParser` that admits every tag the base reads but
an unquoted instance tag that is a single identifier with no version, and fills its part hooks: it reads a
part's expression and makes a `Construction` (private) of a literal with parts.
A literal with none is a value, as the base
makes it. Its tokenizer is `StatementTokenizer` (private), `@this/parser`'s
`ValueTokenizer` with a line mode, in which a line break outside every delimiter
and comment ends the text, as it ends an expression of a list; the FVAL1
reader's tokenizer has no such mode.

## References

* The manual's `docs/manual/flan/README.md`: the expression syntax and
  evaluation rules this package implements.
