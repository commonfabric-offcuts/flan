@this/error
===========

The error classes: `FabrivalError` and its subclasses for syntax errors,
errors in ASTs given as values, runtime errors, misuse of the library API,
and library bugs. Every message is built by a static factory, on its class
but for `FabrivalAstError`, whose factories live in `flan-ast`'s
`FlanAstErrors`, beside the code which finds the problems.

## References

* The manual's `docs/manual/flan/errors.md`: every language-level message
  this package produces, verbatim.
