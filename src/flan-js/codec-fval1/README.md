@this/codec-fval1
=================

FVAL1, the strict interchange syntax for values. `Fval1Parser` reads it: a
series of values or exactly one, each optionally prefixed `fval1:`, over
`@this/fval-syntax`'s `BaseValueParser`, throwing a syntax error for any
pickle or hash tag outside the tag syntax (`@this/util`'s `TagSyntax`), quoted
tags included. Its entry points, `parseOne()`, `parseStream()`, and
`parseNext()` (the next value of a series, and how much text it and what was
before it took, for a reader of one value at a time), take a source (a
string or an iterator of chunks), a path for error locations, and the read
options, of which `errors` is `located` (the default) or `minimal`: minimal
errors have the message without the line and column, and keep the parser from
holding the text of the value being read (see `@this/lexer`). `Fval1Stringifier`
writes a `FabricValue` in the compact or indented output form, optionally
with the `fval1:` prefix, either as plain text or as a sequence of
`@this/output` `Span`s for a renderer to style. Its layout code writes each
piece of text, with its kind, to an `@this/output` `IntfOutputSink`, and the two
entry points differ only in the sink they hand it (`TextSink` or `SpanSink`), so
plain output builds no spans. FVAL1 is strict: a value with a pickle or hash
tag outside the tag syntax (`@this/util`'s `TagSyntax`) is a runtime error,
never quoted. The layout is `Fval1Writer`'s, one instance per write, which the
package exports so that another form can use it, given its own way of writing
a tag, limits past which it cuts a value short (`CutLimits`), and a walk
(`IntfObjectWalk`) which finds what it has to know to write objects: that is how `@this/codec-debug` writes its form
with FVAL1's layout.

## References

* The manual's `docs/formats/fval1/README.md` and the pages of the types'
  classes, in `src/flan-system/skeletons/core/base/` (each one's "Canonical
  output syntax"): the output forms (compact and indented), the line layout of
  `blob` and `hash` values, record key order and quoting, and string escaping,
  which this package implements.
* ECMA-262 [`Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring): the float
  digits, to which the writer adds a trailing `.` for a whole number, per the
  manual's `float` page.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url,
  for hash payloads.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  2.5](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#25-type-tags):
  the type-tag syntax of the data model's wire formats, on which the tag syntax
  the writer enforces is based (through `@this/util`'s `TagSyntax`).
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0),
  the pseudo-random number generator `test/Fval1Stringifier.test.js`
  transcribes, as the tester's `bench/documents.js` does (see the tester's
  `README.md`).
