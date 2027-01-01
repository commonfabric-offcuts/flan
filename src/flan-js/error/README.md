@this/error
===========

The error classes: `FlanError` and its subclasses for syntax errors,
errors in ASTs given as values, runtime errors, misuse of the library API,
and library bugs. Every message is built by a static factory. The factories are
on the error's own class, except for those of `FlanAstError`, which are in
`flan-ast`'s `FlanAstErrors`, beside the code which finds the problems. Also
here are the text of where a span is (`SpanText`), and what finds the lines and
columns for it in a text (`LineLocator`).

## References

* The manual's `docs/flan/errors.md`: every language-level message
  this package produces, verbatim.
