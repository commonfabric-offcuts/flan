@this/lexer
===========

Lexing infrastructure shared by the parsers: `CharStream` (a bounded-lookahead
character stream over a chunk source, with marks), `Token`, `BaseTokenizer`, the
base class of every tokenizer, and `TextBuilder`, which assembles a token's
value from many pieces (the runs and escapes of a long string literal) in time
and memory in proportion to its length. It has no code for any particular
grammar.

`CharStream` is also where the parsers' read options are applied
(`CharStream.optionsFrom()` validates them, and every parser passes them
through). The first is `errors`:

* `located` (the default): a syntax error carries the line and column where it
  was found, in its message (<code><i>path</i>:<i>line</i>:<i>column</i>:
  <i>message</i></code>) and as `line` and `column`. To work them out when an
  error needs them, the stream keeps the text of the top-level value being read,
  so memory is bounded by the longest value.
* `minimal`: a syntax error's message is the bare message text, and its
  `line` and `column` are `null`; the stream keeps only its buffer, bounded
  by a chunk plus the longest token.

Either way, an error from a parser's document level carries `valueIndex`,
the 0-based index of the value being read, and well-formed text is read by
the same code at the same speed: the stream tracks positions only, and a
location is worked out from a position (by the stream's private locator,
which is all that differs) only when an error is made. For an error whose
position was not kept while reading, a parser may also ask for the text the
locator keeps (`retainedTextFrom()`, `null` in the minimal mode) and read it
again.

The other read option, `origin`, is for a text which continues a longer one,
as the rest of an input of which a reader has already taken some: the line
and column of the text's start, and whether a carriage return came just
before it, so that located errors give lines and columns of the whole.

## References

* No outside specification; the stream-and-tokenizers design is this project's
  own (see `docs/development/implementation-notes.md`).
