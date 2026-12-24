@this/output
============

The format-neutral machinery for writing values as text, styled or not. A
writer (`@this/codec-fval1`, `@this/codec-fvj1`, `@this/codec-json`) lays a
value out once, writing each piece of text with its kind to an
`IntfOutputSink`, and the sink decides what that makes: `TextSink` appends the
text to one string and ignores the kinds, so plain output builds no spans,
and `SpanSink` makes each piece a `Span` (a `SpanKind` plus text), which is
what a renderer (`@this/std-tty`'s `AnsiRenderer`) styles by. `TextPassSink`
passes the text on to a function, plain, in batches, as it is made, rather
than collect it; `TextBatcher` makes the batches, for it and for
`@this/std-tty`'s `AnsiPassSink`, the rendered counterpart. `LimitSink` passes
what it is given on to another sink up to a limit on its length or its lines,
and there calls a breaker, which ends the write from outside the writer.

## References

* The manual's `docs/formats/styled-output.md`: the span kinds.
* V8's `ConsString`, in `src/objects/string.h` (V8 14.6, the engine of Node
  26): a string built by `+` held as a tree of the strings appended, until it
  is read, which is the cost `TextSink`'s folding of its tail bounds.
