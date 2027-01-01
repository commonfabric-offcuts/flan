@this/codec-json
================

JSON (RFC 8259) and JSONC (JSON with `//` and `/* */` comments), read into
values and written from them, as the manual's `formats/json.md` specifies:
`JsonParser` and `JsoncParser` read, and `JsonStringifier` writes (the same text
for both, in an indented form or a compact one; it also supplies the
`// -*- jsonc -*-` prefix that `jsonc:prefixed` puts before each value). The
reading grammar is shared: the abstract `BaseJsonParser` holds the whole of it
over a `JsonReader`, and each concrete parser specifies only which tokenizer it
reads with; likewise the private `BaseJsonTokenizer` holds JSON's token grammar,
`JsonTokenizer` adds nothing (it is JSON), and `JsoncTokenizer` adds the
comments. `JsonNode` and `JsonEntry` are the read text's structure, which
`@this/codec-fvj1` decodes on its own terms (FVJ1 is JSON with reserved forms),
and `JsonText` is the string escaping and float text both writers share. The
parsers' entry points (`parseOne()`, `parseStream()`, and `parseNext()`, the
next value of a series and how much text it took) take the read options, of which `errors` is `located` (the
default) or `minimal` (see `@this/lexer`); a node's location is worked out from
its first token only when an error needs it.

Nothing is converted: a JSON number is a float and nothing else, and a value
with no JSON form (an `int` included, since JSON has only floats) is a
runtime error on writing. Death before confusion!

## References

* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html): JSON.
* [ECMA-404, 2nd edition](https://ecma-international.org/publications-and-standards/standards/ecma-404/):
  the JSON syntax.
* Microsoft's [`jsonc-parser`](https://github.com/microsoft/node-jsonc-parser):
  the common meaning of JSONC (JSON with `//` and `/* */` comments), which
  `JsoncTokenizer` follows; cited for the meaning only, no code of theirs is
  used.
* [jsonc.org](https://jsonc.org/): a community draft specification of JSONC
  (not a standards-body document); it credits Microsoft with the format and
  leaves trailing commas optional, which `JsoncTokenizer` does not accept.
  Its "Filename Extension" section gives `// -*- jsonc -*-`, the mode line
  `JsonStringifier` writes as the JSONC prefix.
* The GNU Emacs manual, [Choosing File
  Modes](https://www.gnu.org/software/emacs/manual/html_node/emacs/Choosing-Modes.html):
  the `-*-` mode line the JSONC prefix is in the form of.
* ECMA-262 [`Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring): the float
  digits `JsonText` produces.
* ECMA-262 [`QuoteJSONString`](https://tc39.es/ecma262/#sec-quotejsonstring):
  the string escaping `JsonText` produces.
