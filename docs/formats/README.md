Formats
=======

The syntaxes in which values are read and written, as text or, for a hash, as
bytes. A program reads and writes most of them through the namespace
[`core:dataFormats`](../../src/flan-system/skeletons/core/dataFormats.flan).

* [FVAL1](./fval1/README.md): the native text format of the data model, its
  lexical structure, its output forms, and its grammar.
* [FVJ1](./fvj1.md): the JSON-based wire format, and how values map onto it.
* [JSON and JSONC](./json.md): plain JSON, with and without comments, and how
  values map onto it.
* [The `debug` output form](./debug.md): a way to write any value at all, for a
  person to read.
* [Styled output](./styled-output.md): text in any of the formats, colored with
  ANSI escape sequences, and laid out to a width.
* [Hashing](./hashing.md): `.hash()` and the hash algorithms, among them `fid1`,
  which hashes a value as a stream of bytes.
