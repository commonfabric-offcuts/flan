@this/debug
===========

The `debug` output form, a write-only stringification which never fails:
`DebugStringifier` writes a value in the compact or simple indented form, as
plain text or as `@this/output` `Span`s. It is a subclass of
`@this/codec-fval1`'s `Fval1Stringifier` which overrides only how a tag is
written: where FVAL1 refuses a tag outside the tag syntax, this writes it as
it is if it fits the unquoted syntax the `fvi` language reads, and quoted as
a string otherwise. Everything else is FVAL1's layout, unchanged, so the two
cannot drift apart and FVAL1 pays nothing for this form's existence. There is
no prefixed variant.

## References

* The manual's `docs/manual/formats/debug.md`: the form, which this package
  implements; and `docs/manual/formats/fval1/datatypes/instance.md`, the tag
  syntax and the unquoted syntax the `fvi` language reads beyond it.
