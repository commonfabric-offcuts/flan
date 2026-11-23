@this/codec-debug
=================

The `debug` output form, a write-only stringification which never fails:
`DebugStringifier` writes a value in the compact or simple indented form, as
plain text or as `@this/output` `Span`s. It writes with `@this/codec-fval1`'s
`Fval1Writer`, given its own way of writing a tag and no limit on depth: where
FVAL1 throws for a tag outside the tag syntax, this writes it as it is if it
fits the unquoted syntax Flan reads, and quoted as a string otherwise, and it
writes to any depth, since the form is never read back. Everything else is FVAL1's
layout, unchanged, so the two cannot drift apart and FVAL1 pays nothing for
this form's existence. There is no prefixed variant.

## References

* The manual's `docs/manual/formats/debug.md`: the form, which this package
  implements; and `docs/manual/data-model/README.md` and `instance.md`
  there, the tag syntax and the unquoted syntax Flan reads beyond it.
