Errors
======

Two kinds of error are part of the language: a **syntax error**, reported when
text does not parse as a value or as an expression, and a **runtime error**,
reported when an expression cannot be evaluated against a value. This page
specifies both: when each arises, where a syntax error is located, and the
exact text of every message.

The texts are part of the specification. An implementation must produce them
exactly, character for character, so that a user (or a test) sees the same
report from every implementation. The [conformance suite](../../../conformance)
checks them: a reject case may state the expected syntax error and an `error`
access line may state the expected runtime error, and an implementation must
match both.

An implementation also reports misuse of its own programming interface, such
as an argument of the wrong host-language type, in whatever way is idiomatic
for its host. Those reports are about the implementation, not the language,
and this page does not specify them.

## Syntax errors

A syntax error's message has the form

```
<line>:<column>: <message>
```

where `<line>` and `<column>` locate the problem in the text and `<message>` is
one of the texts in the [syntax error catalog](#syntax-error-catalog) below.
When the text came from a named source, such as a file, the message begins
with that name and a colon instead: `<path>:<line>:<column>: <message>`. The
location (path if any, line, and column) is also available to a program as
data, apart from the message.

### Location

The location is a 1-based line and column within the text being parsed.

* Lines are separated by the newline character (`\n`) alone. A carriage return
  (`\r`) does not end a line; it is an ordinary character for counting.
* A column counts code points from the start of the line, so a character
  outside the Basic Multilingual Plane counts once, and a tab counts once.
* The location of a problem is one of two things, as the catalog says for each
  message:
  * **The start of the offending token**, when the problem is something that is
    present but wrong: a malformed number, an unknown word, a bad escape, an
    invalid payload. For a bad escape the token is the backslash.
  * **The position at which the parser stopped**, when the problem is that
    something required is missing: an `Expected ...` message, or an
    unterminated construct. This is the position just past whatever was
    successfully parsed and past any whitespace and comments after it, which
    may be the end of the text. For an unterminated block comment it is the
    start of the comment.

So `[1,\n  2,\n  3` fails at `3:4` (line 3, just past the `3`), and `1.0_`
fails at `1:1` (the start of the bad number).

### Syntax error catalog

Each entry gives the message template, with `<...>` standing for a part filled
in from the text, and says when it arises and where it is located. Backticks
are part of the text. Every message ends with a period.

A literal taken from the text or the value (a token, a word, a name, a key)
appears in a message between backticks, as is. Where a message shows a value
whose type may vary, the value's rendering in the language's own syntax goes
between the backticks instead, so a string shows with its double quotes, as in
`` `"x"` ``, and an integer as `` `5` ``.

#### Something missing

* `Expected <what>.` -- Located where the parser stopped. `<what>` is one of
  the following, each used in the situation it describes:
  * `` `,` or `]` `` -- after an array element, when neither follows.
  * `` `,` or `}` `` -- after a record property, when neither follows.
  * `` `:` `` -- after a record key, an instance tag, a hash tag, or a
    primitive type name.
  * `` `:)` `` -- after an instance payload.
  * `` `#)` `` -- after a hash payload.
  * `` `=)` `` -- after a primitive form payload.
  * `` `(:`, `(#`, or `(=` `` -- after a `(` which begins none of the three
    parenthesized forms.
  * `` `]` `` -- after a bracket-form key in an expression.
  * `` `value` `` -- at the start of an expression which does not begin with
    `value`. Located at the start of the expression.
  * `` `[`, `.`, or end of expression `` -- after a step in an expression,
    when what follows begins none of those.
  * `a value` -- where a value is required (for example after `:` in a record
    property) but the text ends.
  * `a string` -- where a string literal is required but the text does not
    begin with `"`.
  * `an identifier` -- where an identifier is required (after `@` in a symbol,
    or after `.` in an expression) but no word follows.
  * `a number` -- where a number is required (the count in `void * <N>`) but
    no number-like token follows.
  * `a record key` -- where a record key is required but nothing key-like
    follows.
  * `a tag` -- where an instance or hash tag is required but nothing tag-like
    follows.
  * `a hash payload` -- after the `:` of a hash, when nothing payload-like
    follows.
  * `` `0x` (a bytes literal as hash payload) `` -- when a hash payload begins
    with `(:` but `0x` does not follow.
  * `` hex digits or `:)` `` -- inside a bytes literal, when what follows is
    neither.
  * `a primitive type name` -- after `(=`, when no name follows.
  * `a string or integer key` -- inside the brackets of an expression step,
    when the key is neither. Located at the start of the key.
  * `` `{` after `\u` `` -- in a string, when `\u` is not followed by `{`.
    Located at the backslash.
  * `end of input after the value` -- when exactly one value is required and
    more text follows it.
* `Expected a value; found none.` -- When exactly one value is required and the
  text holds only whitespace and comments. Located where the parser stopped,
  which is the end of the text.
* `Unterminated string.` -- A string literal with no closing `"`. Located at
  the end of the text, or at the backslash if the text ends just after one.
* `Unterminated block comment.` -- A `/*` with no `*/`. Located at the `/*`.

#### Something present but wrong

Each of these is located at the start of the offending token.

* `Unexpected character: `<char>`.` -- A character which cannot begin a value,
  such as `]` or `'`.
* `Unexpected word: `<word>`.` -- A word (a run of letters, digits, and `_`)
  which is not one of `true`, `false`, `null`, `undefined`, `infinity`, or
  `nan`, where a value was expected. Includes a keyword run together with
  more word characters, such as `truefalse`.
* `Invalid number: `<token>`.` -- A number-like token which is not a valid
  integer or float, such as `007`, `1e`, or `1.0_`.
* `Not an identifier: `<word>`.` -- A word where an identifier is required
  (after `@` or in an expression step) but which does not fit the identifier
  syntax, such as `1abc`.
* `Invalid record key: `<word>`.` -- An unquoted record key which is neither
  an identifier nor a minimal whole number, such as `01`.
* `Invalid tag: `<word>`.` -- An unquoted instance or hash tag which does not
  begin with an identifier.
* `Invalid tag version: `<word>`.` -- An instance tag whose `@<version>` is
  not a minimal whole number, such as `Abc@01` or `Abc@`.
* `Invalid escape: `\<char>`.` -- A backslash followed by a character that is
  not one of the recognized escapes, such as `\q`.
* `Invalid `\u{...}` escape.` -- A `\u{` with no hex digits, or no closing `}`
  after them.
* `Code point out of range: `\u{<hex>}`.` -- A `\u{...}` escape beyond
  `10ffff`, with the digits as written.
* `Invalid hex digits: `<run>`.` -- A run of word characters inside a bytes
  literal which are not all hex digits.
* `Odd number of hex digits: `<run>`.` -- A run of hex digits inside a bytes
  literal with an odd count.
* `Hole count must be a positive integer.` -- The `<N>` of `void * <N>` is not
  an integer, or is zero or negative. Located at the start of `<N>`.
* `Invalid hash payload: <reason>` -- An unmarked hash payload which is not
  valid canonical base64url. `<reason>` is one of:
  * `Invalid base64url length.` -- the length is 1 more than a multiple of 4.
  * `Invalid base64url character: `<char>`.`
  * `Non-canonical base64url: leftover bits are not zero.`
* `Hash payload must be non-empty.` -- A hash whose bytes-literal payload has
  no bytes. Located just past the payload.
* `Not a primitive type name: `<name>`.` -- The name after `(=` is not one of
  the sixteen primitive type names (case matters).

#### Primitive form payloads

Each of these is located at the start of the payload. `<type>` is the primitive
type name as written.

* `Bad payload for `<type>`: expected a value of type `<expected>`; got
  `<actual>`.` -- The payload is of the wrong type: not the type itself for a
  type with direct syntax, not `integer` for a temporal type, not `record` for
  `keyPair`, `regExp`, or `unavailable`.
* `Bad payload for `<type>`: missing property `<key>`.` -- A required property
  of a record payload is absent.
* `Bad payload for `<type>`: unexpected property `<key>`.` -- A record payload
  has a property the type does not allow.
* `Bad payload for `<type>`: `<key>` must be a value of type `<expected>`; got
  `<actual>`.` -- A record payload property has the wrong type.
* `Bad payload for `<type>`: `<key>` must be non-empty.` -- A `keyPair` whose
  `algorithm` is the empty string.
* `Bad payload for `<type>`: <reason>` -- The parts of an `unavailable` are
  each well-formed but do not go together. `<reason>` is one of:
  * `Unknown unavailable reason: `<reason>`.`
  * `Unknown unavailable error kind: `<kind>`.`
  * `Unavailable reason `error` requires an error kind.`
  * `Unavailable reason `<reason>` does not take an error kind.`
  * `Unavailable reason `<reason>` does not take an error message.`

## Runtime errors

A runtime error arises while evaluating an [accessor
expression](./accessors.md) against a value. Evaluation stops at the first
step that fails, and the message names that step:

```
In step `<step>`: <message>
```

`<step>` is the source text of the failing step (such as `[5]`, `["x"]`, or
`.length`) with any whitespace around it removed, and `<message>` is one of the
texts in the catalog below.

### Runtime error catalog

* `Unknown getter `.<name>`.` -- `<name>` is not one of the language's
  accessor names at all.
* `Cannot get `.<name>` of a value of type `<type>`.` -- `<name>` is an
  accessor, but not one the value's type supports.
* `Cannot index a value of type `<type>`.` -- A bracket-form step on a value
  whose type has no bracket form.
* `Index must be an integer; got a value of type `<keyType>`.` -- A
  bracket-form step on an array, string, or byte array whose key is not an
  integer.
* `Index <index> out of range (length <length>).` -- An integer index on an
  array, string, or byte array which is negative or not less than the length.
  `<index>` and `<length>` are plain decimal.
* `Index <index> is a hole.` -- An in-range array index at which the array has
  a hole.
* `Record keys are strings; got a key of type `<keyType>`.` -- A bracket-form
  step on a record whose key is not a string.
* `No such key: `<key>`.` -- A string key not present in the record.
* `Cannot get `.errorKind` of an `unavailable` with reason `<reason>`.` -- The
  value's reason is not `error`, so it carries no kind.
* `Cannot get `.errorMessage` of an `unavailable` that carries no message.`

## In `fvi`

The `fvi` tool names each input (`stdin`, a file path, or `--value #<N>`) as
the source path, and reports a language-level error on stderr as one line:
for a syntax error, `fvi: <source>:<line>:<column>: <message>`, and for a
runtime error, `fvi: <source>: In step ...`. See the [`fvi` manual](../fvi.md).
