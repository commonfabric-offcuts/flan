@this/lexer
===========

Lexing infrastructure shared by the parsers: `CharStream` (a bounded-lookahead
character stream over a chunk source, with marks), `Token`, and
`BaseTokenizer`, the base class of every tokenizer. Knows nothing of any
particular grammar.

## References

* No outside specification; the stream-and-tokenizers design is this project's
  own (see `docs/development/implementation-notes.md`).
