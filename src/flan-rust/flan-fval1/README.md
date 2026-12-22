`flan-fval1`
============

FVAL1 reader, canonical FVAL1 writer, `debug` writer, and span-based output
abstraction for Flan's 14 interchange data types:

* `output`: `SpanKind`, `OutputSpan`, `OutputSink`, `TextSink`, and `SpanSink`.
* `syntax_error`: `MAX_DEPTH` (512), `SyntaxLocation`, and `SyntaxError`
  (converting to `core.problem.NotWellFormed@1` while preserving `ends_run`).
* `parser`: `parse_value`, `parse_value_bytes`, `parse_series`, and
  `parse_series_bytes`, reading iteratively up to 512 levels of nesting,
  enforcing array-length and `int`-bit limits, and computing line/column
  locations only on error. Note that `parse_series` and `parse_series_bytes`
  parse the full input and return all values or an error, whereas the JS
  reference's `Fval1Parser.parseStream` yields earlier values before a later
  failure.
* `writer`: `Layout`, `FormatMode`, `write_value`, `stringify_fval1`,
  `stringify_debug`, `spans_fval1`, `spans_debug`, and `message_of`, streaming
  containers iteratively via one resumable iterator per open container.

## References

* `docs/manual/formats/fval1/` and `docs/manual/formats/debug.md`: FVAL1
  grammar, multi-line strings, canonical indentation, and `debug` output form.
* `docs/manual/formats/styled-output.md`: `SpanKind` categories.
* `docs/manual/flan/errors.md` and `docs/manual/limits.md`: syntax error
  wording, token model, error locations, and reader/writer limits.
* JavaScript reference implementation in `src/flan-js/`: `WhitespaceTokenizer`,
  `StringTokenizer`, `ValueTokenizer`, `HexTokenizer`, `Base64UrlTokenizer`,
  `BaseParser`, and `BaseValueParser` (`fval-syntax/`); `Fval1Parser`,
  `Fval1Stringifier`, and `Fval1Writer` (`codec-fval1/`); `DebugStringifier`
  (`codec-debug/`); `StringEscapes` (`text-syntax/`); `FlanSyntaxError`
  (`error/`); and `Utf8Decoder` (`util/`).
