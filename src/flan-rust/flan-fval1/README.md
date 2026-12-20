flan-fval1
==========

FVAL1 reader, canonical FVAL1 writer, and `debug` writer for `FabricValue`
data, built as pure Rust with no OS I/O (targeting native hosts and
`wasm32-wasip2`).

* `output`: span-based output stream (`SpanKind`, `OutputSink`, `TextSink`,
  `SpanSink`) shared by plain and styled terminal renderers.
* `escape`: single-line and multi-line FVAL1 string escaping.
* `writer`: iterative canonical FVAL1 writer (indented and compact, with
  optional `fval1:` prefix) and `debug` writer for data values (supporting
  non-FVAL1 tags).
* `lexer`: hand-written FVAL1 lexer supporting comments, single-line and
  multi-line strings, `\u{...}` escapes, `_`-spaced integers and floats,
  symbols, blobs, hashes, quants, pickles, and messages.
* `parser`: iterative FVAL1 parser (single-value and series) enforcing the
  512-level nesting depth limit without call-stack recursion.

## References

* `docs/manual/formats/fval1/README.md`: the FVAL1 grammar, lexical rules, and
  canonical output forms.
* `docs/manual/formats/debug.md`: the `debug` output form.
* `docs/manual/formats/styled-output.md`: the span kinds emitted by `output`.
