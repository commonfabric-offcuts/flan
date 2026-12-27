@this/codec-debug
=================

The `debug` output form, a write-only stringification of any value:
`DebugStringifier` writes a value in the compact or indented form, as plain text
or as `@this/output` `Span`s. It writes with `@this/codec-fval1`'s
`Fval1Writer`, given its own way of writing a tag, and the limits past which it
cuts a large value short (`CutLimits`), with a `LimitSink` for the limit on the
whole text. Where FVAL1 throws for a tag outside the tag syntax, this writes it
as it is if it fits the unquoted syntax Flan reads, and quoted as a string
otherwise. With no limit on depth, the engine's call stack bounds it, since the
writer is recursive. The private `ObjectWalk` finds, before the first object in
a value is written, the objects which come up in what is written more than once,
for the writer to label, and the state of each, where it is to be shown.
Everything else is FVAL1's layout, unchanged, so the two always agree, and this
form costs FVAL1's reading and writing nothing. There is no prefixed variant.

## References

* The manual's `docs/formats/debug.md`: the form, which this package
  implements; and `docs/flan/values.md` and the page of the class
  `Pickle`, the tag syntax and the unquoted syntax Flan reads beyond it.
