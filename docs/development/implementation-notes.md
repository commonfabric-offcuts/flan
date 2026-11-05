Implementation Notes
====================

Implementation notes for this project.

## Value model

A reference implementation models every one of the twelve types as its own
class, inheriting from a common base; it does not "pun" types onto the host
language's native types even where they line up (JS `bigint` for integers, and
so on). Each accessor from the manual is a member of the value class, with the
base class providing the "not supported by this type" error, and the bracket
form is a method. Accessor results are themselves values, so `.length` yields
an integer value, `.type` and `.tag` yield string values, and so on.

The accessor protocol lives in its own namespace, separate from the
implementation's own API: in JS the accessors are `_model_<name>` getters and
methods (the bracket form being the method `[]`, the member `_model_[]`), read
only by the language runtime, while plain-named members (`length`, `tag`,
`value`, and so on) are for the implementation and return host-language values.
The mapping from the language's accessor names to the protocol happens in
exactly one place, the language runtime, by name lookup and with no list of
names anywhere, so the two sides cannot collide however the implementation names
its own members, and the set of accessors a type supports is nothing but the
members its class defines.

In the JS implementation (`src/fabrival-js/data-model/`, the `@this/data-model` package) the base is
`BaseFabricValue`. One wrinkle: `.type` yields a string value, but the base
class cannot import `FabricString` without a file-level import cycle (which
the dependency check forbids), so each concrete class registers itself with
the base in its static block, and the base looks up the string class by type
name the first time it needs one. The `type` values are cached and shared.

## Hashing

Every value hashes (`.hash`, `.hashUsing()`), but the base class cannot import
the hasher any more than it can import `FabricString`: the hasher walks every
concrete type. So `BaseFabricValue` keeps a registry of hash algorithm
classes by name, and `hashUsing()` looks the implementation up there.
Registration is explicit, not a side effect of loading a module:
`Fabrival.init()`, in the umbrella package, registers the language's `Fid1`
(from `@this/hash-fid1`) and `HashSha256` (from `@this/hash-sha256`), and is
also where a program hooks up an algorithm of its own, by listing it in the
`hashAlgorithms` option. `HASH_ALGORITHMS`
on the base reports what is registered, which is what the runtime and the
CLI validate a name against. The default algorithm that `.hash` uses is not
state of the value or the expression: `DEFAULT_HASH_ALGORITHM` on the base is
`fid1`, `Expression#evaluate()` takes an override as an option, and the CLI
passes `--default-hash` through. The byte stream is produced whole and
digested once, which is what the format calls for; `Fid1.streamOf()` exposes
it so that tests can compare bytes, not just digests.

## Error messages

The text of every language-level error (syntax and access) is specified in the
manual, `docs/manual/language/errors.md`, down to the character, including
where a syntax error is located. The conformance suite checks the texts: reject
cases and `error` access lines state the expected message. So another
implementation copies the catalog rather than inventing its own wording, and
its error classes report stable names (`FabrivalError`, `FabrivalSyntaxError`,
`FabrivalRuntimeError` in JS, where each class holds its name as a literal so
that bundling cannot change it).

## Parsers

Parsers are hand-written recursive descent over tokens, with no parser
generator (so no codegen step in the build and no runtime dependency). The JS
implementation (the `@this/lexer` package for the stream, tokens, and
tokenizer base; `@this/parser` for FVAL; `@this/codec-fvj1` for the
FVJ1 encoding's JSON reader) sets the pattern:

* A character stream (`CharStream`) with the contract of a source that
  delivers text incrementally: consumption in order, bounded lookahead (two
  characters is all the grammar needs), marks for rewinding and for reading
  back the text consumed since, and line and column tracked as characters are
  consumed. It knows nothing of the grammar; whitespace and comments are the
  tokenizers' business. The current implementation holds the text in memory;
  the contract is what lets that change.
* Several tokenizers over that one stream, not one modal tokenizer: the
  ordinary one (`ValueTokenizer`: punctuation including the two-character
  delimiters, numbers, strings, words, symbols), one for the inside of a bytes
  literal (`HexTokenizer`: the `0x` marker and hex runs), one for an unmarked
  hash payload (`Base64UrlTokenizer`), and one for the contents of a string
  literal (`StringTokenizer`: runs, escapes, continuations, and the closing
  quote, so that a bad escape is reported at its backslash). The parser picks
  the tokenizer for its context. A special-context tokenizer hands anything it does not
  recognize to the ordinary one, so that errors name a wrong token rather than
  a wrong character. Each token carries its source text and location.
* Two places choose a tokenizer by looking ahead, and each needs two
  characters: after `[:`, a `0x` (or `0X`) means a bytes literal and anything
  else an instance; after a hash tag's `:`, a `[:` means a bytes-literal
  payload and anything else a base64url one. Beyond that, the parser reads
  tokens in order, with one-token lookahead (scan and rewind) in a few places.
* The value productions are `BaseValueParser`'s, shared by the two value
  grammars: FVAL1 (`Fval1Parser`, which refuses any tag outside the tag
  syntax) and the `fvi` language syntax's literals (`LangValueParser`, which
  admits the broad tag forms, and which the parser inside `Expression`
  extends for the accessor expressions). They sit on a shared token-level
  base (`BaseParser`), which also implements the one rule for syntax errors: a
  wrong token present is reported as `Unexpected token ...; expected ...`, and
  the end of the text where something is required as `Expected ...`. The
  manual's errors page is the specification of the messages.

Lexical points worth knowing when writing another implementation:

* A number token is scanned greedily over `[0-9A-Za-z_.+-]` (starting with a
  digit, a sign, or `.` followed by a digit) and then classified, so `0x1e5`
  is a hex integer, `1e5` is a float, and `1x` or `1.5-3` is one bad token
  rather than two values. A malformed number is still a token; what error it
  produces depends on where it appears (a bad value, a bad record key).
* A word starts with a letter and may contain one `@` followed by more word
  characters, so an instance tag with a version (`Abc@2`) is one token;
  elsewhere such a word is simply not a valid keyword, key, or identifier.
* A keyword followed directly by word characters (`truefalse`, `true_`) is one
  bad token; `true[1]` and `[1][2]` are two values.
* A symbol is one token, `@` immediately followed by its name; `@ florp` is
  an error at the character after the `@`.
* Inside `[: ... :]`, `0x` immediately after the opening delimiter and any
  whitespace selects the bytes form; anything else is an instance tag.

## Writers

Every writer (FVAL1 in both forms, FVJ1, and JSON) has two entry points over
one layout: `stringify()`, which returns plain text, and `spans()`, which
returns the same text as a sequence of `Span`s (a `SpanKind` plus text) for a
renderer to style. The layout code (indentation, line breaking, the bytes
and hash payload line lengths, record key order, string escaping, prefixes,
and the FVJ1 encoding's tagged forms) is written once, and writes each piece
of text with its kind to an `IntfOutputSink`. The entry points differ only in
the sink they hand it:

* `TextSink`, the plain path, appends each piece to a single string and
  ignores the kind. No `Span` is ever made, and the kind is a constant
  argument that costs nothing to pass.
* `SpanSink`, the styled path, makes each piece a `Span`. A line end is a
  newline span of its own followed by an indentation span, which is what lets
  a renderer wrap and border lines without parsing text.

So the choice of styling is made once, at the start of an operation, and the
two paths cannot disagree about layout. `fvi` makes the same choice once per
write: without color it calls `stringify()`, and with it, `spans()` and the
renderer.

A few measurements (with `scripts/dev-bench`) settled the details:

* Appending with `+=` beats collecting pieces in an array and joining them,
  even counting the flattening of the resulting string; V8 builds the string
  as a rope.
* The sink's method calls cost little: an FVJ1 writer that concatenated
  directly, with no sink, was faster by less than a tenth, which is about
  the benchmark's run-to-run variation.
* String escaping checks a string with one regular expression first, and
  escapes (with a global `replace()`) only a string that needs it. Under the
  `u` flag, `\p{Cs}` matches exactly the unpaired surrogates, so the
  expression stays short.

## Placeholder

More to come!
