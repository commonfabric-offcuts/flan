Errors of the formats and Flan
==============================

Three kinds of error are part of the formats and Flan: a **syntax error**,
reported when text does not parse as a value or as a program; an **AST
error**, reported when a value given as a program's AST is not one; and a
**runtime error**, reported when a program cannot be evaluated, or a value
cannot be written in a format. This page specifies them, for all of them,
since FVAL1 and Flan share one syntax, and the formats and Flan one data
model: when each error arises, where it is located, and the exact text of
every message. It has the [syntax errors](#syntax-errors) of FVAL1 and Flan,
which share one catalog; the [Flan AST errors](#flan-ast-errors); the
[syntax errors of JSON](#json-syntax-errors)
and FVJ1; the [runtime errors](#runtime-errors) of Flan, and the encoding
errors of writing a value in FVAL1, FVJ1, or JSON; and how `fvi` reports
them all ([in `fvi`](#in-fvi)). The `flan` command's reports are in its
[manual](../flan-cmd/README.md).

The texts are part of the specification. An implementation must produce them
exactly, character for character, so that a user (or a test) sees the same
report from every implementation. The [conformance suite](../../../conformance)
checks them: a case whose command must fail (a nonzero exit status) may state
the expected syntax error on stderr, and an `error` access line may state the
expected runtime error, and an implementation must match both.

An implementation also reports misuse of its own programming interface, such as
an argument of the wrong host-language type, in whatever way is idiomatic for
its host. Those reports are about the implementation, not the formats or
Flan, and this page does not specify them.

## Syntax errors

A syntax error's message has the form

<pre>
<i>line</i>:<i>column</i>: <i>message</i>
</pre>

where _line_ and _column_ locate the problem in the text and _message_ is
one of the syntax error texts: those [below](#general-and-token-errors),
and those on each construct's page.
When the text came from a named source, such as a file, the message begins
with that name and a colon instead: <code><i>path</i>:<i>line</i>:<i>column</i>:
<i>message</i></code>. The location (path if any, line, and column) is also
available to a program as data, apart from the message.

A syntax error which a data format raises as a program runs (its `parse` or
`readToEnd`, or its reader's `read`, see [data
formats](../runtime/data-formats.md)) is an
[`Error`](./try-and-throw.md#errors-as-values-try-and-throw) a `catch` catches.
Its problem is `core.problem.NotWellFormed@1 { formatName?, message, path?,
line?, column? }`: `formatName` the format's name (`@fval1`, `@flanCode`,
...), `message` the text from the catalog below, and `path`, `line`, and
`column` where in the text it is, as the message gives them (each absent
where the message has no such part). Its message is the syntax error's, location and all, and it is
reported uncaught by that message alone, as it always was, not at a place in
the program; its stack's first frame is the call which raised it.

```console
$ flan --eval 'try { => dataFormats.fval1.parse("[") } catch (e) { => e.problem }'
#core.problem.NotWellFormed@1 {
  column: 2,
  formatName: @fval1,
  line: 1,
  message: "Expected a value.",
  path: "text"
}
```

### Tokens

Text is read as a sequence of **tokens**, and a syntax error is about a token
(or about the end of the text, where a token was required). The tokens of
ordinary syntax are:

* Punctuation: `[`, `]`, `{`, `}`, `(`, `)`, `,`, `:`, `*`, `.`, and `#`;
  and, in a program, `::` (for [argument
  guards](./functions.md#argument-guards), [result
  guards](./functions.md#result-guards),
  [`const`](./declarations.md#const-declarations) and
  [`let`](./declarations.md#let-declarations-and-assignments) declarations, and
  [class members](./classes.md#instance-variables), tried ahead of `:`) and
  `...`, which
  begins a [spread entry](./expressions.md#expressions): three dots in a row are
  one `...` token, tried ahead of a `.`, so `....x` is `...` and `.x`, and
  `....5` is `...`, `.`, and `5`. In FVAL1 text there is no `::` or `...`
  token: two colons are two `:` tokens, and three dots are three `.` tokens.
* A number: a sign, if it begins with one, and the longest run of digits,
  letters, `_`, and each `.` which a digit directly follows, starting with a
  digit; plus, right after a decimal exponent's `e` or `E`, a sign and the run
  after it. A `+` or `-` anywhere else ends the number, so `1+1` is the two
  number tokens `1` and `+1`. It is classified afterward, so `1x`
  and `1.0_` are number tokens which are not valid numbers. In a program, a
  sign begins a number only directly before a digit or the word `infinity`
  or `nan`; any other `+` or `-` there is a
  [prefix operator](./operators.md#prefix-operators)'s token, so `-x` is two
  tokens in a program and one invalid number in FVAL1 text.
* A string, in either
  [form](../data-model/string.md#fval1-syntax): a single-line string, from
  `"` through the matching `"`, or a multi-line string, from its opening run
  of quotes through its closing run. Its contents are tokenized as runs of
  ordinary characters and escape sequences, so an invalid escape is located
  at its backslash.
* In a program, a [template](./templates.md#templates)'s opening backticks
  (and, for a multi-line one, the rest of its opener line). The template's
  text is read character by character after that, and its holes'
  contents as tokens, so an error in its text is located at the character.
* A word: the longest run of letters, digits, and `_` starting with a letter
  or `_`, optionally continued by one `@` and more word characters (a
  pickle tag with a version is one word). So `_1` is a word, not a number.
* A symbol: `@` immediately followed by a string, or by a word with the
  continuation an unquoted tag has: each `.` that a word character follows,
  with the run after it, and then one `@` and more word characters
  (`@a.b.c@2` is one token). A `.` that ends the name or doubles another is
  not part of the symbol.

The base of a [`blob`](../data-model/blob.md#fval1-syntax) or
[`hash`](../data-model/hash.md#fval1-syntax) value comes right after the
`#`: `0x` is read from the text itself, and `base64` is a word. Inside the
brackets, the tokens are runs of digits and punctuation: for hex, runs of word
characters (validated as hex digits, the runs taken together); for base64,
runs of base64url characters, extended with `+`, `/` (where it begins no
comment), and `=` so that digits written in standard base64 or with padding
are reported as such.
The first run inside the brackets also takes in a `.` or `@` and what follows
it, as a tag would, and is a hash's tag if a `:` follows it. Whitespace and
comments between tokens are not tokens. A character which begins no token at
all (such as `'`, `$`, or a lone `=`) is an error in itself.

### Location

The location is a 1-based line and column within the text being parsed.

* Lines are separated by line breaks as the [syntax
  overview](../formats/fval1/README.md#tokens-whitespace-and-comments) defines
  them: `\n`, `\r`, or the pair `\r\n`, which counts as one.
* A column counts code points from the start of the line, so a character
  outside the Basic Multilingual Plane counts once, and a tab counts once.
* The location of a problem is one of these, as the catalog states for each
  message:
  * **The start of the offending token**, when a token is present but is the
    wrong one, or is malformed: an unexpected token, a malformed number, an
    unknown word, an invalid payload (located at its first token), a bad
    escape (located at the backslash).
  * **The end of the text**, when something required is missing and nothing
    follows: an `Expected ...` message at the end of the text, or an
    unterminated string. This is the position past the last character,
    including any trailing whitespace and comments.
    In a list of statements, a line break that ends an expression (see
    [top-level programs](./programs.md#top-level-programs)) is the end of that
    expression's text: something required and missing there is reported in
    the `Expected` form, located at the line break, past any whitespace and
    comments before it on its line.
  * **The start of the construct**, for an unterminated block comment (the
    `/*`), and for something missing inside a token being formed: the name
    after `@` in a symbol (located just past the `@`), or the `{` after `\u`
    in a string escape (located at the backslash). A pickle's tag, which
    must begin right after its `#`, is located the same way: just past the
    `#`.

So `[1,\n  2,\n  3` fails at `3:4` (line 3, just past the `3`), `#Abc@1(1 ]`
fails at `1:10` (the start of the `]` token), and `1.0_` fails at `1:1` (the
start of the bad number).

### `Expected` and `Unexpected token`

When the parser requires something and does not find it, which of two messages
it reports depends on whether a token is present in its place:

* ``Unexpected token `<token>`; expected <what>.`` -- A token is
  present but is not what is required. _token_ is the token's source text. This
  is always the report when a wrong token is present, even when what was
  required is a single specific token (`{a}` reports ``Unexpected token `}`;
  expected `:`.``).
* <code>Expected <i>what</i>.</code> -- Nothing is present: the text ends where
  something is required (or, in a list of statements, a line break ends the
  expression there). Also used for the cases of something missing right after a
  marker (after `@` in a symbol, after `#` in a pickle, and after `\u`),
  where the text that follows is not what the marker needs.

_what_ is drawn from one list of phrases, given in the catalog, so that the
two messages name the same things in the same words. It is one required
thing, or the two or three ways there are to go on where the token is (after
an array element, `` `,` or `]` ``): it does not list everything the grammar
would take next. Where nothing is required and a token is simply out of
place, the message says so by itself: a token after the one value which was
wanted, or a closing delimiter with nothing open (see the catalog).

### General and token errors

The syntax errors of each construct are listed on the construct's own page:
[declarations](./declarations.md#errors), [blocks and control
flow](./blocks.md#errors), [`try` and `throw`](./try-and-throw.md#errors),
[functions](./functions.md#errors), [classes](./classes.md#errors), [doc
comments](./doc-comments.md#errors), [expressions](./expressions.md#errors),
[operators](./operators.md#errors), [templates](./templates.md#errors), and
[imports](./imports.md#errors). This section lists the rest: the errors of
tokens and literals, and those of no one construct.

Each entry gives the message template, with `<...>` standing for a part filled
in from the text, and states when it arises and where it is located. Backticks
are part of the text. Every message ends with a period.

A literal taken from the text or the value (a token, a word, a name, a key)
appears in a message between backticks, as is. Where a message shows a value
whose class may vary, the value's rendering in Flan's own syntax goes
between the backticks instead, so a string shows with its double quotes, as in
`` `"x"` ``, and an `int` as `` `5` ``.

#### Something missing or out of place

* ``Unexpected token `<token>`; expected <what>.`` -- A token
  which is not what is required where it is. Located at the start of the token.
* <code>Expected <i>what</i>.</code> -- Something required is missing at the end
  of the text (or, where a phrase below states so, right after a marker).
  Located at the end of the text, or as the phrase states.

_what_ is one of the following, each used in the situation it describes:
  * `` `,` or `]` `` -- after an array element, when neither follows; in a
    program, only after a run of holes, the other elements being expressions
    (below).
  * `` `,` or `}` `` -- after a record property, when neither follows; in a
    program, only after a `delete` entry, the other values being
    expressions (below).
  * `` `:` `` -- after a record key, after a hash tag which is a string, or
    after a `quant`'s unit.
  * `` `(`, `[`, or `{` `` -- after a pickle tag, where the payload
    begins.
  * `` `)` `` -- after the payload in parentheses of a pickle, in FVAL1.
    (In a program, those parentheses hold an expression, which ends as a
    parenthesized expression does, with `` `)` ``.)
  * `` an expression `` -- at the start of an expression, when the
    text ends or what is there can begin neither (a word is a variable or a
    reserved word, so this arises only for punctuation that opens no value,
    such as `;`, or the `)` of `()`).
  * `an expression operator or end of statement` -- after a statement of a
    [list of statements](./programs.md#top-level-programs), when what follows
    neither goes on with its expression, as an
    [expression
    operator](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
    does (`.`, `[`, `(`, `??`, or a comparison operator such as `:==:`), nor
    ends the statement, as a `;` or a line break does: two statements with
    nothing between them (`1 2`), or a `,` between them. Always the
    `Unexpected token` form. (A stray `=` or compound assignment operator
    has errors of its own, below.)
  * `` `)` ``, `` `]` ``, `` `,` or `)` ``, `` `,` or `]` ``, and
    `` `,` or `}` `` -- after an expression inside a delimiter, when what
    follows neither goes on with the expression nor is one of those: `` `)` ``
    inside parentheses; `` `]` `` after a bracket form's key;
    `` `,` or `)` `` after a method call's, a call's, or a message's argument
    (in FVAL1 too); and, after an
    expression among the entries of a compound literal (an array element, a
    hole count, a record value, or a spread entry's expression),
    `` `,` or `]` `` in an array and `` `,` or `}` `` in a record.
  * `a value` -- where a value is required (for example after `:` in a record
    property) but the text ends.
  * `an identifier or a string` -- where a
    [`memberName`](./grammar.md#productions) is required: after `.` in an
    expression, after `public` in a [class](./classes.md)'s body, and in a
    [message](../data-model/message.md#fval1-syntax), FVAL1's included, its
    name and each keyword.
  * `a message name` -- after a message's `#.` (in FVAL1 and in a program)
    whenever whitespace or a comment comes next, located just past the `.`,
    as with a pickle's tag below.
  * `an identifier` -- where an identifier is required: after `@` in a
    symbol, when no word character or `"` follows. The symbol case is
    `Expected an identifier.` located just past the `@`, whatever follows,
    since the name must immediately follow the `@` to be part of the
    symbol. Also where a [`name`](./grammar.md#productions) is required
    and what is there is neither a word nor `#ident(...)`: after `const`,
    where a [declaration](./declarations.md#const-declarations)'s name is
    required, among a function's argument declarations, and in a
    [class](./classes.md)'s body after `fn`, where a helper function's name
    is required.
  * `` `=` `` -- after the name in a declaration.
  * `` `class` `` -- after `final`, which begins a class statement only.
  * ``a class member (`const`, `let`, `constructor`, `public`, `fn`,
    `class`, `final`, or `static`) or `}` `` -- in a [class](./classes.md)'s
    body, where a member or the body's end is required.
  * ``a static member (`const`, `let`, `public`, `fn`, `class`, `final`, or
    `{`) after `static` `` -- in a class's body, after `static`.
  * ``` `public` or `class` after `final` ``` -- in a class's body, after
    `final`.
  * `a number` -- where a number is required: the count in <code>hole &#42;
    <i>N</i></code> (in a program, where what follows the `*` can begin no
    expression), and the value of a `quant` (`#quant[si.meter@1: "1"]`,
    `#quant[si.meter@1: (1)]`).
  * `a unit` -- where a `quant`'s unit is required, first inside its
    brackets.
  * `a record key` -- where a record key is required.
  * `a tag` -- where a pickle or hash tag is required. After a
    pickle's `#`, it is `Expected a tag.` located just past the `#`
    whenever whitespace or a comment comes next, whatever follows, since the
    tag must immediately follow the `#` (as with the symbol case above).
  * `` `[` `` -- after the base of a `blob` or `hash` value (`#base64(1)`),
    and after the `#quant` of a `quant` value (`#quant(1)`).
  * `` `]` `` -- after the value of a `quant` (`#quant[si.meter@1: 1 2]`).
  * `` hex digits, a tag, or `]` `` -- first inside the brackets of a value
    in hex (`#0x[...]`), when what is there begins none of those.
  * `` base64 digits, a tag, or `]` `` -- the same, in base64 (`#base64[...]`).
  * `` hex digits or `]` `` -- among the hex digits of a value in hex, after
    the first run of digits or the tag's `:`.
  * `` base64 digits or `]` `` -- the same, among base64 digits.
  * `a string key` -- in FVJ1, where a JSON object member must begin.
  * `` `{` after `\u` `` -- in a string, when `\u` is not followed by `{`.
    Always the `Expected` form, located at the backslash.
  * `a line break after the opening quotes of a multi-line string` -- when
    anything else follows the opening run on its line. Always the `Expected`
    form, located just past the run.
  * `a line break after the opening backticks of a multi-line template` --
    the same, for a [template](./templates.md#templates). Always the `Expected`
    form, located just past the run (and its declared hole marker, if
    any).
  * `a line break after the opening dashes of a doc comment` -- the same,
    for a [doc comment](./doc-comments.md#doc-comments): any run of three or
    more
    `-` opens one, so this is also the error for `---` within an
    expression (`a---b`). Always the `Expected` form, located just past the
    run.
* ``Unexpected token `<token>` after the value.`` -- A token after the one
  value, where exactly one value is required, in FVAL1, JSON, JSONC, and
  FVJ1 alike. Located at the start of the token. (A closing delimiter there
  is `Unmatched`, below.)
* ``Unexpected token `<token>` after the expression.`` -- The same, after the
  one expression, where a single expression is required and not a list of
  statements (in the library; `fvi` takes a top-level program).
* ``Unmatched `<closer>`.`` -- A `)`, `]`, or `}` outside every delimiter,
  where nothing is open for it to close: where a statement, an expression, or
  a value would begin (`)`, `1 ?? ]`), or after a complete one (`1 )`,
  `[1]]`, `{ a: 1 }}`). It is the same in a program and in FVAL1, JSON,
  JSONC, and FVJ1 (where `)` is not a token of JSON, and is an
  `Unexpected character`). Located at the closer. Inside a delimiter, a
  closer which is not that delimiter's is reported by what is required where
  it is: `(1]` is ``Unexpected token `]`; expected `)`.``, and `[1, )` is
  ``Unexpected token `)`; expected a value.``
* `Trailing comma not allowed.` -- A `,` directly before the closing
  delimiter of a list (whitespace and comments aside), in any list, in a
  program and in FVAL1 alike: an array (`[1, 2,]`), a record (`{ a: 1, }`),
  a call's arguments, keyword ones included (`f(1,)`,
  `f(k: 1,)`), a template hole's, a braced `throw`'s, a function's
  argument declarations (`fn f(a,) => a`), and an import's names
  (`import { a, } from core:base`). No list takes a trailing `,`. Located at the
  `,`.
* `Expected a value; found none.` -- When exactly one value is required and the
  text holds only whitespace and comments. Located at the end of the text.
* `Unterminated string.` -- A single-line string with no closing `"` on its
  line, or a multi-line string with no closing run. Located at the end of
  the line or of the text, where the string would have had to close, or at
  the backslash if the line or the text ends just after one.
* `Unterminated template.` -- A single-line
  [template](./templates.md#templates) with no closing backtick on its line,
  or a multi-line one with no closing run. Located at the end of the line
  or of the text, where the template would have had to close.
* `Unterminated block comment.` -- A `/*` with no `*/`. Located at the `/*`.

#### Something present but wrong

Each of these is located at the start of the offending token.

* <code>Invalid UTF-8 byte sequence at byte <i>offset</i>.</code> -- In text
  carried as bytes, a byte sequence which is not well-formed UTF-8 (see [Text
  encoding](../formats/fval1/README.md#text-encoding)). _offset_ is the
  zero-based offset of the sequence's first byte, in plain decimal; the location
  is where that sequence begins in the text decoded up to it.
* ``Unexpected character: `<char>`.`` -- A character which begins no token at
  all, such as `'`, `$`, `=`, or a `/` that does not begin a comment (`/x`,
  `/ x`). (A `]` or a `:` where a value is required is a token, and so an
  `Unexpected token`.) A character that is
  not graphic (a control,
  format, or separator character, such as `U+FEFF`) is shown as its `\u{...}`
  escape.
* ``Control character `\u{<hex>}` in a string must be escaped.`` -- An ASCII
  control character (`U+0000` through `U+001F`, or `U+007F`) other than a tab or
  one of a line break, appearing raw inside a string literal. _hex_ is
  the code point in minimal lower case hex. Located at the character.
* <code>Cannot begin a line of a multi-line string with <i>count</i> quotes; the
  string opens with <i>opening</i>.</code> -- A line of a [multi-line
  string](../data-model/string.md#multi-line-strings) begins, after any
  spaces and tabs, with a longer run of quotes than the string opens with.
  Located at the run. Where a `-` is directly before the run, the message
  reads ``with `-` and <count> quotes``, and is located at the `-`.
* ``Cannot use `-` to end a multi-line string with no lines.`` -- The
  closing run of a multi-line string has a `-` before it, which takes off the
  last content line's newline, and the string has no content lines. Located
  at the `-`.
* ``Cannot use `-` to end a multi-line string whose last line ends with `\`.``
  -- The closing run of a multi-line string has a `-` before it, and the
  last content line ends with a `\`, which has suppressed its newline
  already. Located at the `-`.
* `Cannot begin a line of a multi-line string without the indentation of its
  closing quotes.` -- A line of a multi-line string which holds more than
  spaces and tabs does not begin with the indentation of the closing run.
  Located at the start of the line.
* ``Unexpected word: `<word>`.`` -- A word which is not one of `true`, `false`,
  `null`, `undefined`, `infinity`, or `nan`, where a value was expected: in
  FVAL1 text, and in a program for `void` (`it.f(void)`), which is a
  reserved word and not a variable, and for `as` (`[as]`), the
  [coercion operator](./operators.md#the-coercion-operator-as), which is no
  operand. Includes a keyword run together with
  more word characters, such as `truefalse`.
* ``Invalid number: `<token>`.`` -- A number token which is not a valid `int`
  or float, such as `007`, `1e`, or `1.0_`, where a value or a hole count is
  expected.
* ``Not an identifier: `<word>`.`` -- A word where an identifier is required
  (after `.` or as a variable in an expression) but which does not fit the
  identifier syntax, such as `abc@1`, `a@b`, or a word of more than 100
  characters. (After `.`, a string literal is the way to write such a name.)
* ``Invalid symbol: `@<name>`.`` -- An unquoted symbol whose name is not a
  `.`-joined sequence of identifiers, such as `@1abc`, `@a.1`, or `@1_`.
  Located just past the `@`.
* ``Invalid symbol version: `@<name>`.`` -- An unquoted symbol whose
  <code>@<i>version</i></code> is not a decimal integer of at least 1 with no
  leading zero, such as `@sym@0`, `@sym@01`, or `@sym@`. Located just past the
  `@`.
* `` `symbol` too long: more than <max> code points. `` -- A symbol, record
  key, pickle tag, or name (`#ident(...)`, or a string literal after `.` or as
  a method's name) whose string is longer than a symbol may be (see
  [`symbol`](../data-model/symbol.md#overview-and-semantics)); _max_ is 1024.
  The same text for an object key in JSON, JSONC, or FVJ1 text. Located at the
  literal or key. Made at run time, the same is the catchable
  [`SymbolTooLong`](#symboltoolong).
* ``Invalid record key: `<word>`.`` -- An unquoted record key (a word or number
  token) which is neither in the tag syntax nor a minimal whole number, such
  as `01`, `a.b` (a prefixed name with no version), or `a@0`.
* `` Duplicate key: `<key>`. `` -- A record literal naming one key twice,
  however it is written: `{ a: 1, "a": 2 }`. Located at the first key which
  repeats an earlier one. The check is made when the record's closing `}` is
  read, so any syntax error before that point, a duplicate key in a nested
  record included, is the one reported. (A Flan record literal with an
  expression or a `delete` entry in it may repeat a key, the later
  winning;
  see the [`record`](../data-model/record.md#flan-syntax) page.) JSON and FVJ1
  objects have the same message, [below](#json-syntax-errors).
* ``Invalid tag: `<word>`.`` -- An unquoted pickle or hash tag, or `quant`
  unit (for a pickle or a unit, a word or number token; for a hash, the
  first run inside the brackets, which a `:` follows) whose name is not a
  `.`-joined sequence of identifiers, such as `a.1` or `a.1_`, or, for a
  hash, `x-y` or a run of digits written before a `:` (`#0x[01:02]`). Also a
  `#` followed by a decimal digit, which begins a
  [`blob`](../data-model/blob.md#fval1-syntax) or
  [`hash`](../data-model/hash.md#fval1-syntax) value in hex, with something
  other than its base `0x` (`#0X[01]`, `#0b[01]`, `#1abc(1)`); there _word_
  is the run of letters, digits, and `_` after the `#`, located just past the
  `#`.
* ``Invalid tag version: `<word>`.`` -- A pickle or hash tag, or `quant`
  unit, whose
  <code>@<i>version</i></code> is not a decimal integer of at least 1 with no
  leading zero, such as `Abc@0`, `Abc@01`, or `Abc@`.
* ``Cannot use the pickle tag `<tag>` in FVAL1: it is not a valid type tag.`` --
  In FVAL1, a pickle tag outside the [type tag
  syntax](../data-model/README.md#tags): any quoted tag (`"Odd Tag"`, and
  `"Abc@1"` too), which Flan reads; or an unquoted one with no version, such as
  `com.example.Draft`, which Flan reads too, or `widget`, which Flan reports as
  the next entry states. _tag_ is as written, quotes included. A tag malformed
  in both syntaxes is `Invalid tag` or `Invalid tag version` instead.
* ``The pickle tag `<word>` must be quoted: write `#"<word>"`.`` -- In
  Flan, a `#` followed by an identifier other than
  `base64` and `quant` (which begin a [`blob`](../data-model/blob.md) or
  [`hash`](../data-model/hash.md) value in base64 and a
  [`quant`](../data-model/quant.md)), an unquoted tag of a single component
  with no version, whatever comes after it:
  `#widget(1)`, `#Foo`, and `#Foo + 1` alike. Such a pickle tag is written
  quoted (see [`pickle`](../data-model/pickle.md#flan-syntax)). _word_
  is as written.
* ``Cannot use the hash tag `<tag>` in FVAL1: it is not a valid tag.`` -- The
  same, for a hash's algorithm tag outside the
  [tag syntax](../data-model/README.md#tags), such as `"x-y"` or `a.b`.
* ``Cannot use the quant unit `<unit>` in FVAL1: it is not a valid tag.`` -- The
  same, for a
  [`quant`](../data-model/quant.md#fval1-syntax)'s unit outside the tag
  syntax, such as `"x-y"` or `a.b`.
* ``Unknown format prefix `<prefix>`.`` -- An identifier immediately followed
  by `:` at the top level of a text, where only the format prefix `fval1:` is
  recognized, such as `fval2:` or `fval:`. _prefix_ is as written, colon
  included. Located at the identifier.
* <code>Cannot use <i>what</i> after an indexed entry; indexed entries come last
  in an array literal.</code> -- An element, a spread, or a run of holes after
  an [indexed entry](./expressions.md#expressions) in an array literal, as in
  `[0: 1, 2]`. _what_ is `an element`, `a spread`, or `a run of holes`.
  Located at its start.
* ``An indexed entry's index must be an `int` literal or in parentheses.``
  -- An [indexed entry](./expressions.md#expressions) whose index is anything
  else: another literal (`[@a: 1]`, `[1.5: 1]`), or an expression written
  without parentheses (`[x: 1]`, `[n + 1: 2]`). Located at the index, or, for
  an expression, at the `:` after it.
* ``An indexed entry's index must not be negative; got `<index>`.`` -- An
  [indexed entry](./expressions.md#expressions) whose index is a negative `int`
  literal, as in `[-1: 1]`. A computed one is the runtime error of arrays'
  `.with()` instead. Located at the index.
* ``Cannot use the format prefix `<prefix>` in an expression.`` -- An
  identifier immediately followed by `:` at the start of an expression, where
  a literal takes no format prefix (recognized or not). _prefix_ is as
  written, colon included. Located at the identifier.
* ``Invalid escape: `\<char>`.`` -- A backslash followed by a character that is
  not one of the recognized escapes, such as `\q`.
* ``Invalid `\u{...}` escape.`` -- A `\u{` not followed by one or more code
  points of hex digits, separated by commas with only spaces around them, and
  then a `}`: for example `\u{}`, `\u{ 1b}`, `\u{1b,}`, `\u{1b,,5b}`, or a
  `\u{1b` with no closing `}`.
* ``Code point out of range: `\u{<hex>}`.`` -- A code point in a `\u{...}`
  escape beyond `10ffff`, with its digits as written. An escape of several
  code points is checked for this once it is otherwise valid, and the message
  gives the first one out of range.
* ``Invalid hex digits: `<run>`.`` -- A run of word characters among the hex
  digits of a `blob` or `hash` value which are not all hex digits, such as
  `gg`, or a hash's tag left without its `:` (`#0x[fid1 0102]`).
* ``Odd number of hex digits: `<run>`.`` -- The hex digits of a `blob` or
  `hash` value, taken together across whitespace and comments, with an odd
  count; _run_ is all of them. Located at the first digit.
* `Hole count must be a positive integer.` -- The _N_ of <code>hole &#42;
  <i>N</i></code> is not an `int`, or is zero or negative. Located at the start
  of _N_.
* <code>Invalid base64 payload: <i>reason</i></code> -- The base64 digits of a
  `blob` or `hash` value, taken together across whitespace and comments, which
  are not valid unpadded, canonical base64url. Located at the first digit. The
  checks run in this order, and the first that fails is the reason reported:
  * `` `<char>` is a standard base64 character; base64url uses `-` and `_`. ``
    -- the payload contains `+` or `/`; _char_ is the first of them.
  * `Padding is not allowed.` -- the payload contains `=`.
  * `Invalid base64url length.` -- the length is 1 more than a multiple of 4.
  * `Non-canonical base64url: leftover bits are not zero.`

## Flan AST errors

A program may be given not as text but as its [AST](./ast/README.md), a value
(see [ASTs from data](./ast/from-data.md)), as `flan` takes a file of
FVAL1 text which begins `fval1:`. Before it runs, the value is checked
against the [Flan AST types](./ast/README.md#types), node by node, depth first, each
node's fields in the order its type lists them, and the first problem found
is an **AST error**. Its message begins with where in the tree the problem
is: ``At `<path>`: ``, the path being the fields and array indexes from the
root to the place, the fields joined by `.` and each index written
<code>&#91;<i>index</i>&#93;</code> (`` At `statements[1].args[0]`: ``), or `At
the root: ` for the root itself. A host reports it as it does a syntax error, at
the source the value was read from (see the [`flan`
manual](../flan-cmd/README.md)).

What follows <code>At <i>path</i>: </code>, as ``a `<type>` `` names a node's
type with its article (``an `If` ``, ``a `Call` ``), _field_ a field, _what_ a
value's description (``a value of class `<class>` ``, or `` `true` `` or
`` `false` `` for a `boolean`), and _name_ and _key_ a name and a
keyword:

* <code>Expected a Flan AST node; got <i>what</i>.</code> -- a value which is
  not a `pickle`; or ``... got a pickle tagged `<tag>`.`` for a pickle
  whose tag is not in the `core.flan.ast` namespace.
* ``Unknown Flan AST type `<tag>`.`` -- a pickle of a tag in the
  namespace which names no type, or another version of one.
* ``Expected an expression; got a `<type>`.`` -- a `VarDef`, a `VarSet`,
  an `Import`, an `OptionalGuard`, a `VoidGuard`, or a `Program` where an
  expression must be (a `Program` stands only at the root, and an
  `OptionalGuard` or a `VoidGuard` only as a `Function`'s `resultGuard`); also
  ``Expected an expression or a `VarSet`; ...`` for a block's statement,
  ``Expected a `VarDef`; ...`` for one of its `vars`, ``Expected a `VarRef`;
  ...`` for an `Arg`'s, a `VarDef`'s, a `ClassVar`'s, or an `OptionalGuard`'s
  `guard`, ``Expected a `VarRef`, an `OptionalGuard`, or a `VoidGuard`; ...``
  for a `Function`'s `resultGuard`, and ``Expected an `Import`; ...`` for one of
  a program's `imports`.
* ``Expected a `Program`; got a `<type>`.`` -- a root which is not a
  `Program`, where a program to run must be one (a bare `Block`, say).
* ``Expected a `Function` with a `name`; got one without.`` -- one of a
  block's `funcs` with no `name`.
* ``Expected a `Class` with a `name`; got one without.`` -- likewise, a
  `Class` among a block's `funcs` (a class statement) with no `name`.
* ``Expected the payload of a `<type>` to be a `record`; got <what>.`` (or
  `` `null` `` for an `Intrinsics`).
* ``Missing field `<field>` of a `<type>`.`` -- a required field absent,
  an `Arg`'s `key` for a keyword argument, or `resultOpt` on a `Function`
  whose `resultGuard` is a `VoidGuard`.
* ``Unexpected field `<field>` in a `<type>`.`` (or ``in a span.``) -- a
  field the type does not have.
* <code>Expected <i>form</i>; got <i>what</i>.</code> -- a field whose value is
  not of its form, located at the field: `` a `symbol` ``; `` `true` (or no such
  field) `` for a flag such as `opt`; an `array` of the nodes it holds;
  `an element (no hole); got a hole.` for a hole in one; a non-empty array
  for a block's `imports`, `vars`, or `funcs`, which are absent when empty;
  one of the kinds of argument for an `Arg`'s `kind`; a
  `string` source, <code><i>scheme</i>:<i>path</i></code>, for an `Import`'s
  `source`, and a non-empty array of binding records `{ key, name }` for its
  `bindings` (which a namespace import, one with a `symbol` `namespace`, may
  leave out); a span record,
  a `string` for its `path`, and a non-negative `int` for its `start` and
  `length`.
* ``Cannot declare `<name>` twice.`` -- two of a block's `imports`' names
  (a namespace import's name among them), `vars`, and `funcs` with one
  name, two of an `Import`'s `bindings` with one `name`, or two of a
  function's arguments; located at the second.
* ``Cannot use namespace `<name>` as a value; name one of its bindings,
  `<name>.<name>`.`` -- a reference, in a `Program`'s `body`, to the name of
  one of its namespace imports, which nothing binds; located at the body.
* ``Cannot use `class.<name>` outside a class's body.`` -- a class-side
  reference (a `VarRef` of `class`) in a `Program`'s `body` but not in a
  class's code; located at the body.
* ``Cannot declare the keyword argument `<key>` twice.`` -- two keyword
  arguments of one keyword.
* ``Cannot put an argument of kind `@<kind>` after one of kind `@<kind>`.``
  -- a function's arguments out of their order (`required`, `opt`, at most
  one `rest`, the keyword ones, at most one `keywordRest`).
* <code>Expected keyword pairs (an even number of elements); got
  <i>count</i>.</code> -- a `Message`'s `keywords` of an odd count of
  elements, or none.
* ``Cannot give the keyword argument `<key>` twice.`` -- a `Message`'s
  `keywords` with one keyword twice; located at the second.
* <code>Expected at least two operands; got <i>count</i>.</code> -- a
  `VoidWrangler` with fewer than two.
* ``A `Literal` cannot hold a value of class `<class>`.`` -- a literal whose
  value is, or holds at any depth, an `object` or an `iota`, which have
  identity and so are never data written as itself; located at that value.
* A stated result which goes nowhere (see
  [ASTs from data](./ast/from-data.md)), with the message the syntax
  error for the same program's text has (``Cannot use a `=>` statement in
  an `if` whose value is not used.`` and the rest, in
  [blocks](./blocks.md#errors)); located at the `Block`'s `result`, or at
  the `Call` of `break`.
* A rule of a `Class` broken (see [classes](./classes.md#errors)), with the
  message the syntax error for the same class's text has; located at the
  node the syntax error is located at (a `VarSet`, a `VarRef`, a member's
  `Function`, the `Class` itself), or the nearest one with a path.
* ``Cannot declare `<name>` twice.`` -- also two of a `Class`'s instance
  variables and helper functions of one name.
* ``Cannot use `<name>` in its own declaration.`` -- a `VarRef` or a
  `VarSet` of a `VarDef`'s `name` in its `guard` or `expr`, which no binding
  inside the `expr` hides, as the syntax error for the same declaration's text
  (see [declarations](./declarations.md#errors)); located at the `VarRef` or
  `VarSet`.
* ``Cannot give a result in this function.`` and ``Cannot return a value from
  this function.`` -- a `Function` whose `resultGuard` is a `VoidGuard` with a
  non-block `expr` or a `Block` `result`, or with an unshadowed use of `break
  return` other than a bare `break()` call with no arguments (see
  [`FunctionAst`](./ast/FunctionAst.md)); located at the offending expression
  or call.
* ``Cannot use `<word>` outside a loop.`` and ``Cannot use `<word>` here:
  no loop encloses it in this function.`` -- a reference to a loop's
  breaker (`break break` or `break continue`, which a `while` binds) which
  no loop binds, or which only a loop outside its `Function` binds, as an
  unnamed `break` or `continue` there would be in text (the hint about a
  `block` included); located at the reference.

## JSON syntax errors

Text read as [JSON or JSONC](../formats/json.md), or as
[FVJ1](../formats/fvj1.md) (which is JSON), is mostly subject to JSON syntax
errors, reported with the messages above: <code>Expected <i>what</i>.</code> and
`` Unexpected token `<token>`; expected
<what>. `` with JSON's tokens (`{`, `}`, `[`, `]`, `,`, `:`, strings, numbers,
and the words `true`, `false`, and `null`), `` Unexpected word `<word>`. `` for
any other word, `` Invalid number: `<token>`. `` for a number-like token outside
JSON's number grammar, `` Invalid escape: `\<char>`. `` for an escape JSON does
not have, `Unterminated string.`, `Expected a value; found none.` for a text
with no value where one is required, and `` Unexpected character: `<char>`. ``.
Whitespace between tokens is JSON's only (space, tab, newline, carriage return);
in JSON and FVJ1 a `/` outside a string is an unexpected character, while in
JSONC it begins a comment, and a block comment that never ends is `Unterminated
block comment.`, located at its start.

The messages particular to JSON, each located at the start of the offending
token (a key's location is that of the key):

* `` Number out of range: `<token>`. `` -- A number literal too large in
  magnitude for a double. (An FVAL1 float literal out of a double's range has
  the same message; see [`float`](../data-model/float.md#fval1-syntax).)
* `` Invalid `\u` escape; four hex digits must follow. `` -- A `\u` not
  followed by four hex digits. Located at the backslash.
* `Control character in a string must be escaped.` -- A character below U+0020
  inside a string, unescaped. Located at the character.
* `` Duplicate key: `<key>`. `` -- An object naming one key twice. Located at
  the second occurrence. (A record literal in FVAL1 has the same message,
  [above](#something-present-but-wrong).)

### FVJ1 syntax errors

The messages particular to FVJ1, on top of JSON's:

* `` Expected the `fvj1:` prefix. `` -- The text does not begin with the prefix
  where an encoded value is required. Located where the value was required.
* `` Negative zero must be written as `SpecialNumber@1`. `` -- A number literal
  whose value is negative zero. (Plain JSON reads `-0` as the float negative
  zero.)
* `` Reserved key `/` must name a tag. ``
* `` Reserved key `<key>` must be a type tag. `` -- A key beginning with `/`
  whose remainder is not a type tag, such as `/widget` (with no version) or
  `/sys.Boop`, and which is not `/object`, `/quote`, or `/hole`.
* `` Reserved key `<key>` must be the only key of its object. ``
* `` `/hole` must be an array element. ``
* `` `/hole` must be a positive integer. `` -- Located at the count.
* `` `/object` must hold an object. `` -- Located at the state.
* `` Bad state for `<tag>`: <reason> `` -- A standard type's state which the
  type does not accept, located at the state (or, for a property, at that
  property, or at the state when the property is missing). _reason_ is one
  of:
  * <code>expected <i>what</i>.</code> -- where _what_ is `` `null` ``, `a
    string`, `an object`, or `` one of `"-0"`, `"NaN"`, `"+Infinity"`,
    `"-Infinity"` ``.
  * `` missing property `<key>`. ``
  * `` unexpected property `<key>`. ``
  * `` `<key>` must be a string. ``, and for a `Message@1`'s arguments,
    `` `args` must be an array. ``, `` `keywords` must be a record. `` (an
    object which reads as another type, a tagged form, included), and
    `` `args` must have no holes. ``
  * `` `<key>` must be a `Bytes@1` value. `` -- a `KeyPair@1` key.
  * `` `<key>` must be non-empty. `` -- a `KeyPair@1` algorithm.
  * `` `tag` is outside the tag syntax. `` -- a `Hash@1` algorithm tag, such
    as `""` or `a.b`.
  * `Invalid base64url length.`, `Invalid base64url padding.`,
    `` Invalid base64url character: `<char>`. ``, and
    `Non-canonical base64url: leftover bits are not zero.`
  * `an integer needs at least one byte.` and `integer bytes are not minimal.`
  * <code>a symbol's string is at most <i>max</i> code points.</code> -- a
    `Symbol@1` state past a symbol's limit (_max_ is 1024); and
    <code>&#96;name&#96; is at most <i>max</i> code points.</code>, a
    `Message@1` name past it.
  * The `Unavailable@1` vocabulary and pairing rules, in the same words as
    the [payload problems](#payload-problems): `` Unknown unavailable
    reason: `<reason>`. ``, `` Unknown unavailable error kind: `<kind>`. ``,
    `` Unavailable reason `error` requires an error kind. ``,
    `` Unavailable reason `<reason>` does not take an error kind. ``, and
    `` Unavailable reason `<reason>` does not take a message. ``.

In a message, a key is written as Flan's own string syntax writes
its content in the compact form (without the quotes), so a control character
or unpaired surrogate in it appears in a `\u{...}` escape and the message
stays on one line.

## Runtime errors

A runtime error arises while evaluating an [expression](./README.md) in an
environment, and evaluation stops there. Its message has the form

<pre>
<i>location</i>: <i>message</i>
</pre>

where _message_ is one of the texts in the
[catalog](#runtime-error-catalog) below, and _location_ is where in the
program the error arose: the extent of the part of the program being
evaluated, from its first character through its last. A host which has the
program's source, as `fvi` does, gives it in lines and columns, counted as a
syntax error's [location](#location) is:
<code><i>path</i>:<i>line</i>:<i>column</i>-<i>endColumn</i></code> for a part
on one line, and
<code><i>path</i>:<i>line</i>:<i>column</i>-<i>endLine</i>:<i>endColumn</i></code>
for one which crosses lines, where _endLine_ and _endColumn_ are those of the
part's last character; a part of one character is given as its start alone,
<code><i>path</i>:<i>line</i>:<i>column</i></code>. Where a host has only the
[span](./ast/spans.md) of the program's AST and not the source, the location is
<code><i>path</i>@<i>start</i>+<i>length</i></code>: the span's start, as a
count of code points from the start of the source, and its length in code points
(`+1` for a part of one character), with the path the span gives or
[inherits](./ast/spans.md). As much of that as the span has is given: with no
path to give, nor any inherited, the location begins `@`; with no length (or a
length of `0`), it is the start alone
(<code><i>path</i>:<i>line</i>:<i>column</i></code>, or
<code><i>path</i>@<i>start</i></code>); with no start, it is _path_. With no
span at all (an AST built without them), the message is _message_ alone.

The location is the extent of the innermost part of the program being
evaluated when the error arose, among those with a span (see
[spans](./ast/spans.md)): the call that failed, a getter call,
method call, bracket form, or call, which spans all of its text, its target
included (so `it[0].length` is located at all of `it[0].length`, and a failure
of its `it[0]` at `it[0]` alone); for an operator, the whole of
it, from its first operand, or for a
[prefix operator](./operators.md#prefix-operators), from the operator, as in
`!it[0]`; the argument a method rejects
(an error about one of a method's arguments, such as
`` Argument 1 of `.hash()` must be … ``, is located at that argument, inside
any parentheses, or at the spread's operand among whose elements it
is: so an array or record literal's computed key, spread, or hole count of
the wrong class is located there, since the literal desugars to method
calls; see [arrays](./ast/from-text.md#arrays) and [records](./ast/from-text.md#records)); a variable with no binding; or the expression of a `const` declaration
which produces `void`. The parts of an
[array literal](./ast/from-text.md#arrays) are arguments of the calls it desugars to,
so an element, a spread's operand, or a hole count which an array rejects is
located at itself. A part of a
program with no span of its own is located by the nearest part around it
which has one. So `[it[@x]]`, `it.hash(it[@x])`,
`intrinsics.iota().name ?? it[@x]`, and `const x = it[@x]` against `[1]` each
report ``Index must be an `Int`; got a value of class `Symbol`.`` located at
`it[@x]`: `program:1:2-7`, `program:1:9-14`, `program:1:27-32`, and
`program:1:11-16`.

The one runtime error that is about a name rather than an operation is an
unbound variable:

* ``Unbound variable: `<reference>`.`` -- A variable with no binding in scope:
  no [declaration](./declarations.md#const-declarations) of the name in a
  statement
  before the one it is in (or [function
  statement](./functions.md#function-statements) in the run it is in), and none
  in the environment, nor an import (the
  [command-line prelude](../runtime/imports.md#the-command-line-prelude)'s
  included, if the program has it). (`fvi` finds this
  before evaluating anything and reports it as a usage error instead, located
  where the variable first appears.)
  _reference_ is the variable as a program writes it: the name, or
  <code>#ident("<i>name</i>")</code> for a name which is not an identifier or
  which is a reserved word. For a few names, the message adds, before its
  period, what to do instead: for `core`, ``; import what is used from a
  `core:` source, such as `import { json } from core:dataFormats` ``;
  for `globals`, ``; use `args`, `argv`, or `env`, as the vat grants them
  ``; for `iota`, ``; make an `iota` with `intrinsics.iota()` ``; and for
  `exit`, ``; use the vat's own, `intrinsics.exit` ``. A name the vat grants,
  such as `stdout`, is never unbound in a program which takes its grant
  through its free names (see [vats](../runtime/vats.md)).
  Its problem is `core.problem.UnboundVariable@1 { reference :: String,
  span :: ?Span }`. A program can catch it where it arises as the program
  runs (from an AST made otherwise than by parsing); one found before the
  program runs is not catchable by the program. One which
  [`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
  finds in the program it is given is an error of that call, which the making
  program can catch, with the variable's span in the given program as `span`.

Four runtime errors are found when a program is prepared, before any of it
is evaluated: an [import](./imports.md#imports) of what is not there, or a
[guard](./guards.md#names-in-a-guard) naming a `let` variable. Each is located at
the import (or at the reference, for a namespace import's binding or a guard
name), and `fvi` and `flan` report them as they report an unbound variable,
before reading any input:

* ``Cannot import from `<source>`: no such source.`` -- An import from a
  source which the context the program is prepared in does not offer (see
  [import sources](../runtime/imports.md)): one no context has, or one this
  one leaves out, such as `cap:` in a system Flan module.
* ``Cannot import `<name>` from `<source>`: it has no `<name>`.`` -- An
  import of a name its source does not bind. _name_ is the source's
  binding's name, as the import writes it before any renaming.
* ``Cannot import `<namespace>.<name>`: `<source>` has no `<name>`.`` -- A
  reference to a namespace import's binding of a name its source does not
  bind. Located at the first such reference.
* ``Cannot use `<reference>` as a guard: it is a `let` variable.`` -- A
  [guard](./guards.md#names-in-a-guard) whose name refers to a mutable
  [`let`](./declarations.md#let-declarations-and-assignments) variable (in a
  block, at the top level, or as a class's instance or static variable).
  _reference_ is as for an unbound variable.

Their problems are [`ImportNoSource`](#importnosource),
[`ImportNoName`](#importnoname),
[`ImportNoNamespaceName`](#importnonamespacename), and
[`MutableGuard`](#mutableguard). As with an unbound variable, one which
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
finds in the program it is given is an error of that call, which the making
program can catch, with the import's (or the reference's) span in the given
program as `span`.

An AST made otherwise than by parsing (see [Flan AST types](./ast/README.md)) may
hold an assignment the parser would reject, which fails when it is
evaluated:

* ``Cannot bind `<reference>`: it is not a `let` variable.`` -- A
  [`VarSet`](./ast/VarSetAst.md) whose name is bound to a value (or to `void`),
  as a `const`, an argument, a catch name, a function's name, an import, or
  the environment (`stdout`, say) binds one, rather than to a
  [`let`](./declarations.md#let-declarations-and-assignments)'s variable.
  _reference_ is as for an unbound variable. An optional `VarSet` whose
  expression produces `void`, assigned to a variable not declared optional,
  is ``Cannot use an expression which produces `void` as the value of a
  variable not declared with `?`.``
  Its problem is `core.problem.NotAVariable@1 { reference :: String }`.

### Runtime error catalog

Each runtime error's problem is one of these, by name: its tag and fields
(each field as <code><i>name</i> :: <i>Type</i></code>, the class of its
values, with `?` before the class for one which may be absent, and
<code>[...<i>Type</i>]</code> for an array of them), the templates of its
message, with `<...>` standing for a part filled in from a field, and
when it is raised. A program reads the fields of an `Error`'s problem (see
[errors as values](#errors-as-values)); `core:errors`' `messageOf()` renders
the message.

Some objects' methods raise several of these, as follows:

* The messages of a [stream](../runtime/streams.md)'s methods and a
  [data format](../runtime/data-formats.md)'s `write`:
  `Cannot print a string with an unpaired surrogate.` (`printStr`);
  for their [keyword arguments](./functions.md#keyword-arguments), besides
  the runtime's `` Method `.write()` takes no keyword argument `<key>`. ``
  for one they do not take (`format` included, since the format is the one
  whose `write` is called, and an unknown format is no getter of
  `core:dataFormats`),
  `` Keyword argument `<key>` must be <expected>; got a value of class
  `<class>`. `` (_expected_ is a class with its article, ``a `Boolean` ``,
  or two joined by "or"),
  `` Unknown print layout: `<name>`. ``,
  `` Cannot use the keyword argument `<key>` with the format `<format>`. ``
  (`layout` or `indent` with `fvj1`, which has no layout; `prefixed` with a
  format which has no prefix),
  `` Keyword argument `indent` must be an integer from 1 through 16; got
  <n>. ``, and
  `` Cannot use the keyword argument `indent` with `layout: @compact`. ``
  (the compact layout has no indentation);
  and for the
  [style keyword arguments](../runtime/data-formats.md#the-style-keyword-arguments),
  `` Unknown width: `<name>`. ``; and, checked as the value is printed (and
  so worded as the print options they are, which is also how they read for
  `fvi`'s own results), `` Print option `width` must be an integer from 50
  through 10000, or `@none`; got <width>. ``,
  `` Print option `palette` must be a palette record: <problem> `` and
  `` Print option `style` must be a style record: <problem> ``
  (_problem_ is what is wrong with the record; for a color which is not
  one color, such as a record giving one per depth, `` Invalid color: must
  be one color, as a string; got a value of class `<class>`. ``), and
  `` Cannot use a `border` palette entry without a print option `width` of
  a number of columns. `` A first argument of `write` which is not an output
  stream is `` Argument 1 of `.write()` must be an `OutputStream`; got a
  value of class `<class>`. `` A value which the format cannot write is
  that format's encoding error, below, located at the method call. Each of
  these has a problem, listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* The messages of a [data format](../runtime/data-formats.md)'s `reader` and
  `readToEnd` and an [input stream](../runtime/streams.md#input-streams)'s
  methods: for a first argument of `readToEnd` which is not an `InputStream`,
  `` Argument 1 of `.readToEnd()` must be an `InputStream`; got a value of class
  `<class>`. ``; for a first argument of `reader` which is not a
  `RewindableInputStream`, `` Argument 1 of `.reader()` must be a
  `RewindableInputStream`; got a value of class `<class>`. ``, or
  [`StreamNotRewindable`](#streamnotrewindable) for a plain `InputStream`;
  for the keyword argument `split` of
  [`string.reader`](../../../src/flan-system/skeletons/core/base/StringFormat.flan#reader),
  besides the runtime's
  `` Method `.reader()` takes no keyword argument `<key>`. `` (or
  `.readToEnd()`) for one it does not take (`format` included, since the format
  is the one whose method is called, and `split` for any format but `string`),
  `` Keyword argument `<key>` must be <expected>; got a value of class
  `<class>`. `` and `` Unknown read split: `<name>`. ``; and for a read which
  the stream's source of bytes fails, as a host's input does with an I/O error,
  `` Cannot read from `<stream>`: <problem>. `` (or <code>Cannot read from an
  input stream: <i>problem</i>.</code> for a stream with no name), where
  _problem_ is what the source said: for a host's input, the error's code alone,
  such as `EIO` (the POSIX name of the error), so that the message is the same
  wherever the tool runs. Each is located at the method call. Input which
  `.readToEnd()` or a reader's `.read()` cannot read in its format is the
  format's syntax error, located in the input as a whole and named by the
  stream's name, as `stdin:2:5:` (see [mixing
  reads](../runtime/streams.md#mixing-reads)). Each runtime error here has a
  problem, listed under [the problems of options and
  I/O](#the-problems-of-options-and-io); a syntax error does not yet.
* The messages of a [data format](../runtime/data-formats.md)'s `parse`:
  for a first argument which is neither a `string` nor a `blob`,
  `` Argument 1 of `.parse()` must be a `String` or a `Blob`; got a value of
  class `<class>`. ``; for a keyword argument `path` which is not a
  `string`, `` Keyword argument `path` must be a `String`; got a value of
  class `<class>`. ``; and besides the runtime's `` Method `.parse()` takes no
  keyword argument `<key>`. `` for any other keyword. Each is located at
  the method call, or at the argument. Text which `parse` cannot parse in
  its format, a `blob` which is not well-formed UTF-8, and text holding no
  value or more than one, are the format's syntax errors, located in the
  text and named by the `path` keyword argument (`text` without it), as
  `text:1:3:` (see
  [parsing text](../runtime/data-formats.md#parsing-text)).
* The messages of the [file system](../runtime/file-system.md)'s methods:
  <code>Cannot open file: <i>code</i>.</code> for a file which cannot be opened,
  with the host's error code alone, such as `ENOENT` (or `Cannot open file.` if
  the host gives none); and for the keyword argument of `openWrite`, besides
  the runtime's `` Method `.openWrite()` takes no keyword argument
  `<key>`. `` for any other,
  `` Keyword argument `append` must be a `Boolean`; got a value of class
  `<class>`. `` Each is located at the method call. Each has a problem,
  listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* For the keyword argument `from` of the search methods of the array-like
  types (`locate` and its kin), `` Keyword argument `from` must be an `Int`;
  got a value of class `<class>`. `` and, for a negative one, `` Keyword
  argument `from` must not be negative; got `<value>`. `` Each is located
  at the method call.

<!-- BEGIN generated: problem-reference -->
<!-- Generated by `src/tester/lint/problem-reference.js`; do not edit. -->

#### ArgCount

Problem: `core.problem.ArgCount@1 { callee :: Symbol, name :: ?Symbol,
min :: Int, max :: ?Int, actual :: Int }`.

* ``Method `.<name>()` takes at least <min> arguments; got <actual>.``
* ``Method `.<name>()` takes <min> arguments; got <actual>.``
* ``Method `.<name>()` takes 1 or 2 arguments; got <actual>.``
* ``Method `.<name>()` takes 1 through 3 arguments; got <actual>.``
* ``Function `<name>` takes <min> arguments; got <actual>.``

A call of a [function](../runtime/function.md) with the wrong number of
arguments. _name_ is the function's name, and the rest is as for a method: ``
Function `f` takes 0 arguments; got 1. `` For a function with no name (one a
function expression made without one), it is `Function takes ...`, with no name.
For a function with a rest argument, called with fewer arguments than it
requires, it is ``Function `<name>` takes at least <least> argument(s); got
<actual>.`` For one with optional arguments and no rest argument, it is
``Function `<name>` takes <least> or <most> arguments; got <actual>.`` when it
declares one optional argument, and <code>... takes <i>least</i> through
<i>most</i> arguments ...</code> when it declares more, as `` Function `f` takes
1 through 3 arguments; got 4. ``

#### ArgHasHole

Problem: `core.problem.ArgHasHole@1 { callee :: Symbol, name :: Symbol,
index :: Int, hole :: Int }`.

* ``Argument <index> of `.<name>()` must not have holes; index <hole> is a
  hole.``

An array argument with a hole where the method takes only elements, as the run
an array's `.locateSeq()` and its kin look for: `[1, 2].locateSeq([1, hole])` is
`` Argument 1 of `.locateSeq()` must not have holes; index 1 is a hole. ``

#### ArgNegative

Problem: `core.problem.ArgNegative@1 { callee :: Symbol, name :: Symbol,
index :: Int, value :: Int }`.

* ``Argument <index> of `.<name>()` must not be negative; got `<value>`.``

A method argument which is a count, of an `int` less than 0. _value_ is the
argument in plain decimal: `intrinsics.emptyArray(-1)` is `` Argument 1 of
`.emptyArray()` must not be negative; got `-1`. ``

#### ArgNotWellFormed

Problem: `core.problem.ArgNotWellFormed@1 { callee :: Symbol, name :: Symbol,
index :: Int, expected :: String, why :: String }`.

* ``Argument <index> of `.<name>()` must be <expected>: <why>``

A method argument of the right class which is not well-formed as what the method
takes, where what is wrong with it is a sentence of its own, _why_. The palettes
and colors of [`core:tty`](../runtime/tty.md) are such arguments:
`modeOf("nope")` is `` Argument 1 of `modeOf()` must be a color: Invalid color:
`"nope"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#`
and three or six hex digits). ``, and `overlayPalette({}, { bogus: {} })` is ``
Argument 2 of `overlayPalette()` must be a palette record: Unknown span kind:
`bogus`. ``

#### ArgOutOfRange

Problem: `core.problem.ArgOutOfRange@1 { callee :: Symbol, name :: Symbol,
index :: Int, min :: Int, max :: Int, value :: Int }`.

* ``Argument <index> of `.<name>()` must be from <min> to <max>; got
  `<value>`.``

A method argument which is an `int` outside the range the method takes. _value_
is the argument in plain decimal: `exit.break(256)`, whose status is from 0 to
255, is `` Argument 1 of `.break()` must be from 0 to 255; got `256`. ``, and so
is a byte to search a `blob` for: `#0x[01].locate(256)` is `` Argument 1 of
`.locate()` must be from 0 to 255; got `256`. ``

#### ArgWrongClass

Problem: `core.problem.ArgWrongClass@1 { callee :: Symbol, name :: Symbol,
index :: Int, expected :: [...Symbol], className :: Symbol }`.

* ``Argument <index> of `.<name>()` must be a `<expected>`; got a value of class
  `<className>`.``

A method argument of a class the method does not take. _index_ is the argument's
position, counting from 1. `.hash()` takes a `Symbol`, so `.hash("fid1")` is ``
Argument 1 of `.hash()` must be a `Symbol`; got a value of class `String`. ``
Where an argument may be of more than one class, _expected_ lists them, joined
by `or`: a record key given to `.with()` is ``must be a `Symbol` or a `String`
``. The stream a data format's `write` writes to is such an argument:
`json.write(5, x)` is `` Argument 1 of `.write()` must be an `OutputStream`; got
a value of class `Int`. ``

#### ArgWrongValue

Problem: `core.problem.ArgWrongValue@1 { callee :: Symbol, name :: Symbol,
index :: Int, expected :: String, actual :: String }`.

* ``Argument <index> of `.<name>()` must be <expected>; got <actual>.``

A method argument of the right class which is not a value the method takes in
that place. A string's search methods take a one-code-point string as an item:
`"abc".startsWith("ab")` is `` Argument 1 of `.startsWith()` must be a
one-code-point `string`; got a `string` of 2 code points. `` (a string to look
for goes to `.startsWithSeq()` and its kin). A built-in function's argument
errors are worded the same way, the call written as the function's,
<code><i>name</i>()</code>: a depth given to `core:tty`'s `resolvePalette()`
must be one of three symbols, so `resolvePalette({}, @none)` is `` Argument 2 of
`resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@none`. ``

#### ArgsHaveHole

Problem: `core.problem.ArgsHaveHole@1 { index :: Int }`.

* `Arguments must not have holes; index <index> is a hole.`

The arguments of a call with an argument spread, made into one array (see [Flan
AST types](./ast/CallAst.md#calls-whose-message-is-made-as-they-run)), or a
message's positional arguments, where that array has a hole, which no argument
can be. _index_ is that of the array's first hole among all the arguments, in
plain decimal: so `it.f(...[1, hole * 3])` reports `Arguments must not have
holes; index 1 is a hole.`, located at the arguments (here the spread's operand,
`[1, hole * 3]`), and `it.f(0, ...[1, hole])` reports index 2, located at the
argument list, `(0, ...[1, hole])`.

#### ArgsUnpaired

Problem: `core.problem.ArgsUnpaired@1 { callee :: Symbol, name :: Symbol,
actual :: Int, single :: Boolean }`.

* ``Method `.<name>()` takes an even number of arguments; got <actual>.``
* ``Method `.<name>()` takes one argument or an even number of them; got
  <actual>.``

A call of a method which takes its arguments in pairs, the intrinsics object's
`.record()`, with an odd number of them: `intrinsics.record(@a)` is `` Method
`.record()` takes an even number of arguments; got 1. `` A method which also
takes one argument alone, a record's or an array's `.with()`, says `takes one
argument or an even number of them`, as `` Method `.with()` takes one argument
or an even number of them; got 3. ``

#### ArrayTooLong

Problem: `core.problem.ArrayTooLong@1 { max :: Int }`.

* `Array too long: more than <max> elements.`

An array past this implementation's [limit](../limits.md) on array length. _max_
is the limit.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### AsTargetNotClass

Problem: `core.problem.AsTargetNotClass@1 { className :: Symbol }`.

* ``The target of an `as` must be a class; got a value of class `<className>`.``

A coercion whose right-hand side is not a class: `5 as 7`, `5 as @float`.
Located at the right-hand side.

#### AsWrongResult

Problem: `core.problem.AsWrongResult@1 { methodName :: Symbol,
toClassName :: Symbol, className :: Symbol }`.

* ``The method `<methodName>` converting to class `<toClassName>` produced a
  value of class `<className>`.``

A coercion whose converting method (a value's `op as`, a class's `op as from`)
answered with a value not an instance of the target.

#### BorderWithoutWidth

Problem: `core.problem.BorderWithoutWidth@1 {}`.

* ``Cannot use a `border` palette entry without a print option `width` of a
  number of columns.``

A `border` palette entry used without a print option `width` that is a number of
columns.

#### BreakerFinished

Problem: `core.problem.BreakerFinished@1 { breakerName :: ?Symbol }`.

* `Cannot return: its function call has finished.`
* ``Cannot `break`: its loop has finished.``
* ``Cannot `continue`: its loop has finished.``
* `Cannot exit: the program has finished.`
* ``Cannot `break`: its block has finished.``

A call of a [breaker](../runtime/breaker.md)'s method `break` once the `block`
which made it has finished. Located at the call. The wording follows only the
name the breaker is bound to: for `return`'s, ``Cannot return: its function call
has finished.``; for `break`'s and `continue`'s, ``Cannot `break`: its loop has
finished.`` and ``Cannot `continue`: its loop has finished.`` (whatever loop
form made them); and for the [exit
breaker](../runtime/breaker.md#the-exit-breaker)'s, `exit`, ``Cannot exit: the
program has finished.``

#### ClassLacksGetter

Problem: `core.problem.ClassLacksGetter@1 { name :: Symbol, className :: Symbol
}`.

* ``Cannot get `.<name>` of a value of class `<className>`.``

A getter call on a value whose class has no getter of that _name_: the method
<code>get <i>name</i></code> is not one of its methods, reported in words for a
getter call. (There is no separate notion of a name being "not a getter at all":
a getter exists only as a class's method, so `.bogus` and `.length` on an `int`
are the same error. The same method call written <code>."get
<i>name</i>"()</code> reports [`ClassLacksMethod`](#classlacksmethod) instead.)
In this and the method entries, _name_ is written as an identifier when it is
one and as a string literal otherwise: `."op []"`.

#### ClassLacksMethod

Problem: `core.problem.ClassLacksMethod@1 { name :: Symbol, className :: Symbol
}`.

* ``Cannot call `.<name>()` on a value of class `<className>`.``

A method call whose _name_ is not a method the value's class has. (A method
exists only as a class's method, under its whole name: a method call with the
name from a getter call, such as `.length()`, is this error, since the class's
method is `get length`.)

#### ClassNotWritable

Problem: `core.problem.ClassNotWritable@1 { formatName :: Symbol,
className :: Symbol }`.

* ``Cannot write a value of class `<className>` as <formatName>.``

Writing an [identity-bearing
object](../runtime/README.md#identity-bearing-objects), which is not data.
_className_ is `Iota` or the class of an object.

#### ColorUnknown

Problem: `core.problem.ColorUnknown@1 { subject :: Symbol, name :: Symbol }`.

* ``Unknown print color: `<name>`.``

An option naming a color which names none. _subject_ is what the options are of
(see [the problems of options and I/O](#the-problems-of-options-and-io)).

#### CommandOptionNeedsValue

Problem: `core.problem.CommandOptionNeedsValue@1 { option :: String,
needs :: String }`.

* `` `<option>` needs <needs>. ``

A command-line option which takes a value, given none, or given an empty one
which it does not take (see [`core:options`](../runtime/options.md#problems)).
_option_ is the option as the argument spells it; _needs_ is what it takes, as
its description words it (`a path`).

#### CommandOptionNotAChoice

Problem: `core.problem.CommandOptionNotAChoice@1 { option :: String,
value :: String, choices :: [...String] }`.

* `` `<option>` takes `<choice>`. ``
* `` `<option>` takes `<choice1>` or `<choice2>`. ``
* `` `<option>` takes `<choice1>`, `<choice2>`, or `<choice3>`. ``

A command-line option given a value which is not one of its _choices_ (see
[`core:options`](../runtime/options.md#problems)). _value_ is the value given.

#### CommandOptionRepeated

Problem: `core.problem.CommandOptionRepeated@1 { option :: String }`.

* ``Cannot repeat `<option>`.``

A command-line option given more than once, which its description does not allow
(see [`core:options`](../runtime/options.md#problems)).

#### CommandOptionTakesNoValue

Problem: `core.problem.CommandOptionTakesNoValue@1 { option :: String,
choices :: ?[...String] }`.

* `` `<option>` takes no value. ``
* `` `<option>` takes no value, or `<choice>`. ``
* `` `<option>` takes no value, `<choice1>`, or `<choice2>`. ``

A command-line option which takes no value, given one; or one whose value is
optional, given a value which is not one of its _choices_ (see
[`core:options`](../runtime/options.md#problems)).

#### CommandOptionUnknown

Problem: `core.problem.CommandOptionUnknown@1 { arg :: String }`.

* `Unknown option: <arg>`

A command-line option word which names no option (see
[`core:options`](../runtime/options.md#problems)). _arg_ is the word, value and
all (`--bogus=1`), or, in a cluster of short options, the one unknown (`-x`).

#### CommandOptionsConflict

Problem: `core.problem.CommandOptionsConflict@1 { option1 :: String,
option2 :: String }`.

* ``Cannot combine `<option1>` with `<option2>`.``

Two command-line options given together which the description says conflict (see
[`core:options`](../runtime/options.md#problems)), each named by its long name
(`--write-to`), or its short name if it has no long one.

#### ComparedClassesDiffer

Problem: `core.problem.ComparedClassesDiffer@1 { firstClassName :: Symbol,
secondClassName :: Symbol }`.

* ``Cannot compare a value of class `<firstClassName>` with one of class
  `<secondClassName>`.``

An [intra-type comparison](../runtime/comparison.md#the-intra-type-comparisons)
(`==`, `!=`, `<`, `<=`, `>`, `>=`, or `<=>`, which call the intrinsics object's
methods of those names with `infix ` before them, or the method `op ==` or `op
<=>` of a value) of two values of different types, the first value's (the
method's receiver's) class named first: those compare only two values of one
type. So `1 == 1.0` reports `` Cannot compare a value of class `Int` with one of
class `Float`. `` Only the two values compared, or the values of two `quant`s of
one unit, can be of different types this way: the parts of arrays, records,
pickles, and messages are compared as the inter-type comparisons compare them,
so `[1, "x"] == [2, 5]` is `false`. (The inter-type comparisons compare values
of any two types.) The method `op :<=>:` reports the same for an argument which
is not of the receiver's type: `(1)."op :<=>:"(1.)`. (The ordering comparisons
order values of any two types.)

#### ComparedTooDeep

Problem: `core.problem.ComparedTooDeep@1 { max :: Int }`.

* `Cannot compare the values: nesting too deep: more than <max> levels.`

A comparison, of either set, or the method `op :==:`, `op :<=>:`, `op ==`, or
`op <=>`, on two values whose comparison goes more than 512 levels down, each
array, record, pickle, and message a level (a message's arguments being an array
and a record within it): an implementation [limit](../limits.md#nesting-depth).

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ComparedUnitsDiffer

Problem: `core.problem.ComparedUnitsDiffer@1 { first :: Symbol, second :: Symbol
}`.

* ``Cannot compare quants of different units: `<first>`, `<second>`.``

An intra-type comparison of two [`quant`](../data-model/quant.md)s whose units
differ, the first value's unit named first. So `#quant[m: 1.0] == #quant[s:
1.0]` reports ``Cannot compare quants of different units: `m`, `s`.`` Two of one
unit whose values are an `int` and a `float` report
[`ComparedClassesDiffer`](#comparedclassesdiffer) for those values.

#### DefinitionNotEvaluated

Problem: `core.problem.DefinitionNotEvaluated@1 { name :: Symbol }`.

* ``Cannot use `<name>` before its definition is evaluated.``

A class statement's `extends` which uses the name of a function or class
statement of its run which comes at or after it: a run's definitions are
evaluated in order (see [subclasses](./classes.md#subclasses)).

#### DivisionByZero

Problem: `core.problem.DivisionByZero@1 {}`.

* `Division by zero.`

The arithmetic operator `/` or `%`, or the method `op /` or `op %`, of an `int`
with a divisor of zero: `1 / 0`.

#### EndedByController

Problem: `core.problem.EndedByController@1 {}`.

* `The vat was ended by its controller.`

A [vat](../runtime/vats.md) ended by its controller: by a call of its `end()`,
or because the vat which made it ended. It is seen as a vat's `endReason`, and
as the cause of a `VatEnded` error.

#### EngineFailure

Problem: `core.problem.EngineFailure@1 { kind :: Symbol, message :: ?String }`.

* `The engine failed: the stack overflowed.`
* `The engine failed: <message>.`

An error the engine raised, not the language (in JS, a `RangeError` such as a
stack overflow), in the program of a [vat](../runtime/vats.md): it ends that
vat, no `catch` or `finally` in it running on the way (see [errors which end the
run](#errors-which-end-the-run)). It is seen as the cause of a `VatEnded` error,
in the vat that called it, where a `catch` can catch that error;
[`fvi`](../fvi/README.md#errors-and-exit-status) and
[`flan`](../flan-cmd/README.md#errors-and-exit-status) report it as the failure
of the program they run, whether it arose in parsing the program, its arguments,
or its input, in evaluating the program, or in writing its value or its AST.
_kind_ is `@stackOverflow` for a stack overflow (the program's recursion too
deep, say), and `@other` for any other failure, whose _message_ is the engine's
own account of it. Unlike the other texts on this page, these are not part of
the specification: no particular wording is promised, nor any detail of the
problem, and either may differ between implementations, engines, and versions.

#### Exited

Problem: `core.problem.Exited@1 { status :: Int }`.

* ``The vat's program called `exit` with status <status>.``

A [vat](../runtime/vats.md)'s program calling `exit`, which ends that vat. It is
seen only as the cause of a `VatEnded` error, in the vat that called it.

#### FileOpenFailed

Problem: `core.problem.FileOpenFailed@1 { why :: ?String }`.

* `Cannot open file: <why>.`
* `Cannot open file.`

A file the [file system](../runtime/file-system.md) cannot open. _why_ is the
host's error code (`ENOENT`, say), absent when the host gave none.

#### Fvj1PayloadInvalid

Problem: `core.problem.Fvj1PayloadInvalid@1 { tag :: Symbol, detail :: String
}`.

* ``Cannot write a pickle tagged `<tag>` as FVJ1: <detail>``

Writing as FVJ1 a pickle whose tag is one of the [standard pickle
tags](../data-model/standard-pickle-tags.md), and whose payload is not one the
tag takes. _detail_ is the [payload problem](#payload-problems), as the message
reads it.

#### Fvj1QuantUnitUnsupported

Problem: `core.problem.Fvj1QuantUnitUnsupported@1 { unit :: Symbol,
units :: [...Symbol] }`.

* ``Cannot write a `quant` with the unit `<unit>` as FVJ1: FVJ1 has a form only
  for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`.``

Writing as FVJ1 a `quant` whose unit is not one of the standard quant units.
_units_ lists those.

#### Fvj1QuantValueNotInt

Problem: `core.problem.Fvj1QuantValueNotInt@1 { unit :: Symbol,
className :: Symbol }`.

* ``Cannot write a `quant` with the unit `<unit>` as FVJ1: expected an `Int`;
  got a value of class `<className>`.``

Writing as FVJ1 a `quant` under one of the standard quant units whose value is a
`float`.

#### Fvj1TagIsQuantForm

Problem: `core.problem.Fvj1TagIsQuantForm@1 { tag :: Symbol, unit :: Symbol }`.

* ``Cannot write a pickle tagged `<tag>` as FVJ1: the tag is FVJ1's form of a
  `quant`, written `#quant[<unit>: <int>]`.``

Writing as FVJ1 a pickle whose tag is FVJ1's tag of one of the [standard quant
units](../data-model/quant.md#overview-and-semantics) (`EpochNsec@1`,
`EpochDay@1`, `DurationNsec@1`, and `DurationDay@1`), which reads back as a
`quant`. _unit_ is the unit whose tag it is.

#### Fvj1TagIsStandardType

Problem: `core.problem.Fvj1TagIsStandardType@1 { tag :: Symbol }`.

* ``Cannot write a pickle tagged `<tag>` as FVJ1: the tag conflicts with an FVJ1
  standard type.``

Writing as FVJ1 a pickle whose tag is one of the standard types that stand for
another type there (`BigInt@1`, `Bytes@1`, `Hash@1`, `Message@1`,
`SpecialNumber@1`, `Symbol@1`, and `Undefined@1`), which read back as a value of
that type.

#### GivenFunctionResult

Problem: `core.problem.GivenFunctionResult@1 { callee :: Symbol, name :: Symbol,
expected :: String, actual :: String }`.

* ``The result of the function given to `.<name>()` must be <expected>; got
  <actual>.``
* ``The result of the function given to `<name>()` must be <expected>; got
  <actual>.``

A result of the function given to a method or function (such as `core:guards`'
`from()`), which is not what it needs of it. For a method, located at the
method's call; for `from()`, located where the guard is used (at `.accepts()`,
`.assertAccepts()`, or the guarded call, result guard, declaration, or
assignment). _what_ is `` `void` ``, ``a value of class `<class>` ``, a string's
length, or an out-of-range `int` in plain decimal. A string's and a `blob`'s
`.map()` need an element of their own: `"ab".map(fn (-, -) => 1)` is `` The
result of the function given to `.map()` must be a one-code-point `string`; got
a value of class `Int`. ``, and `#0x[01].map(fn (-, -) => 256)` is `` The result
of the function given to `.map()` must be an `int` from 0 to 255; got `256`. ``
(A record's and an array's `.map()` take any result, `void` included.) A
`.filter()` or `from()` predicate needs a `Boolean`: `[1].filter(fn (-, -) =>
1)` is `` The result of the function given to `.filter()` must be a `Boolean`;
got a value of class `Int`. ``

#### GrantNameMissing

Problem: `core.problem.GrantNameMissing@1 { name :: Symbol }`.

* ``The vat's grant must have an entry named `<name>`.``

A [vat](../runtime/vats.md)'s `init()` with a grant which lacks an entry the vat
needs: one for a name its program uses free, or, for a top-level program,
`resultFile` or `format` (see [initialization and the
face](../runtime/vats.md#initialization-and-the-face)). With no grant at all,
every entry is lacking. Located at the call of `init()`.

#### GrantNameTaken

Problem: `core.problem.GrantNameTaken@1 { name :: Symbol }`.

* ``Cannot give a top-level program `<name>` from the vat's grant: that entry is
  for writing its results.``

The `init()` of a [vat](../runtime/vats.md) of a [top-level
program](../runtime/vats.md#top-level-programs) which uses free the name
`resultFile`, `format`, or `print`: the vat takes the grant's entry of that name
for writing the program's results, and gives the program none. Located at the
call of `init()`.

#### HashAlgorithmUnknown

Problem: `core.problem.HashAlgorithmUnknown@1 { algorithm :: Symbol }`.

* ``Unknown hash algorithm: `<algorithm>`.``

The argument of `.hash()` is a symbol whose string names no algorithm Flan
defines. _name_ is that string, not the symbol's syntax: `.hash(@md5)` reports
`` Unknown hash algorithm: `md5`. ``

#### ImportNoName

Problem: `core.problem.ImportNoName@1 { name :: Symbol, source :: String,
span :: ?Span }`.

* ``Cannot import `<name>` from `<source>`: it has no `<name>`.``

An [import](./imports.md#imports) of a name its source does not bind, found when
the program is prepared, before any of it is evaluated. _name_ is the source's
binding's name, as the import writes it before any renaming. _span_, present
where
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
raises it, is the import's span in the program the vat is made of.

#### ImportNoNamespaceName

Problem: `core.problem.ImportNoNamespaceName@1 { namespace :: Symbol,
name :: Symbol, source :: String, span :: ?Span }`.

* ``Cannot import `<namespace>.<name>`: `<source>` has no `<name>`.``

A reference to a namespace [import](./imports.md#imports)'s binding of a name
its source does not bind, found when the program is prepared, before any of it
is evaluated. Located at the first such reference. _span_, present where
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
raises it, is that reference's span in the program the vat is made of.

#### ImportNoSource

Problem: `core.problem.ImportNoSource@1 { source :: String, span :: ?Span }`.

* ``Cannot import from `<source>`: no such source.``

An [import](./imports.md#imports) from a source which the context the program is
prepared in does not offer (see [import sources](../runtime/imports.md)): one no
context has, or one this one leaves out, such as `sys:` in a user program.
_span_, present where
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
raises it, is the import's span in the program the vat is made of.

#### IndexNotInt

Problem: `core.problem.IndexNotInt@1 { className :: Symbol }`.

* ``Index must be an `Int`; got a value of class `<className>`.``

A bracket form on an array, string, or `blob` whose key is not an `int`.

#### IntTooLarge

Problem: `core.problem.IntTooLarge@1 { max :: Int }`.

* `` `int` too large: more than <max> bits. ``

An arithmetic operator, or its method, whose result's magnitude has more bits
than an `int` can here (see [limits](../limits.md)), as a literal too large is a
syntax error with the same text.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### JsonFloatNotWritable

Problem: `core.problem.JsonFloatNotWritable@1 { text :: String }`.

* ``Cannot write the float `<text>` as JSON.``

Writing as JSON a float which is `nan`, `infinity`, or `-infinity`, which JSON
has no number for. _text_ is the float as Flan writes it.

#### JsonHolesNotWritable

Problem: `core.problem.JsonHolesNotWritable@1 {}`.

* `Cannot write an array with holes as JSON.`

Writing as JSON an array with holes, which JSON has no form for.

#### KeywordMissing

Problem: `core.problem.KeywordMissing@1 { callee :: Symbol, name :: ?Symbol,
key :: Symbol }`.

* ``Method `.<name>()` requires the keyword argument `<key>`.``
* ``Function `<name>` requires the keyword argument `<key>`.``

A call of a function without a required keyword argument the function declares
(`Function requires ...` for a function with no name). Located at the call.

#### KeywordUnknown

Problem: `core.problem.KeywordUnknown@1 { callee :: Symbol, name :: ?Symbol,
key :: Symbol }`.

* ``Method `.<name>()` takes no keyword argument `<key>`.``
* ``Function `<name>` takes no keyword argument `<key>`.``

A call of a [function](../runtime/function.md) with a [keyword
argument](./functions.md#keyword-arguments) the function does not declare, when
it has no keyword rest argument (`Function takes ...` for a function with no
name). Located at the call.

#### MarkLimitExceeded

Problem: `core.problem.MarkLimitExceeded@1 { limit :: Int }`.

* `Cannot read past a mark's limit of <limit> bytes.`

A read of a
[`RewindableInputStream`](../runtime/streams.md#rewindable-input-streams) that
would look past an active [`StreamMark`](../runtime/streams.md#streammark)'s
`maxBytes` limit (_limit_). Live marks stay intact and rewindable.

#### MarkReleased

Problem: `core.problem.MarkReleased@1 {}`.

* `Cannot rewind to a released mark.`

[`.rewind()`](../../../src/flan-system/skeletons/core/base/StreamMark.flan#rewind)
on a [`StreamMark`](../runtime/streams.md#streammark) that has already been
released or invalidated by rewinding to an earlier mark.

#### MethodNotOverridable

Problem: `core.problem.MethodNotOverridable@1 { className :: Symbol,
name :: Symbol, superclassName :: Symbol, static :: ?Boolean }`.

* ``Cannot override final method `<name>` of class `<superclassName>` in class
  `<className>`.``
* ``Cannot override final static method `<name>` of class `<superclassName>` in
  class `<className>`.``

A class which defines a method, or a static method (for which _static_ is
`true`), that a class over it (_superclassName_) declares
[`final`](./classes.md#final-methods): found as the class is made. Located at
the class.

#### MethodResult

Problem: `core.problem.MethodResult@1 { methodName :: Symbol,
expected :: String, actual :: String }`.

* ``The result of `.<methodName>()` must be <expected>; got <actual>.``

A result of a protocol method (such as a custom guard's `.accepts()` called by a
built-in guard from [`core:guards`](../runtime/guards.md)), which is not what
the protocol requires. _actual_ is `` `void` `` or ``a value of class `<class>`
``. Located where the guard is used (at `.accepts()`, `.assertAccepts()`, or the
guarded call, result guard, declaration, or assignment).

#### MutableGuard

Problem: `core.problem.MutableGuard@1 { reference :: String, span :: ?Span }`.

* ``Cannot use `<reference>` as a guard: it is a `let` variable.``

A [guard](./guards.md#names-in-a-guard) whose name refers to a mutable
[`let`](./declarations.md#let-declarations-and-assignments) variable (in a
block, at the top level, or as a class's instance or static variable). Found
when the program is prepared, before any of it is evaluated. Located at the
guard name. _span_, present where
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
raises it, is that reference's span in the program the vat is made of.

#### NegativeExponent

Problem: `core.problem.NegativeExponent@1 { exponent :: Int }`.

* ``Exponent must not be negative; got `<exponent>`.``

The arithmetic operator `**`, or the method `op **`, of an `int` with a negative
exponent, whose power an `int` cannot hold: `2 ** -1`.

#### NotAChildVat

Problem: `core.problem.NotAChildVat@1 {}`.

* `Cannot reap a vat which is not one of this vat's children.`

A [vat](../runtime/vats.md)'s `reap()` given a vat which is not one of its
`children`: not made by it, or already reaped.

#### NotAClass

Problem: `core.problem.NotAClass@1 { className :: Symbol, operator :: Symbol }`.

* ``Cannot use `<operator>` with a value of class `<className>`: it is not a
  class.``

A [`new`](./expressions.md#construction-new) of a value which is not a
[class](../runtime/class.md), so has no method `op new`; an
[`instanceof`](./operators.md#the-instance-test-operator-instanceof) whose
right-hand side is not one, so does not answer `op instanceof from` (located
there); or a class statement's `extends` which gives no class (see
[subclasses](./classes.md#subclasses)): _operator_ is `new`, `instanceof`, or
`extends`. (The same method calls written `."op new"(...)` and `."op instanceof
from"(...)` report this too.)

#### NotAVariable

Problem: `core.problem.NotAVariable@1 { reference :: String }`.

* ``Cannot bind `<reference>`: it is not a `let` variable.``

A [`VarSet`](./ast/VarSetAst.md) whose name is bound to a value (or to `void`),
as a `const`, an argument, a catch name, a function's name, an import, or the
environment (`stdout`, say) binds one, rather than to a
[`let`](./declarations.md#let-declarations-and-assignments)'s variable.
_reference_ is as for an unbound variable. An optional `VarSet` whose expression
produces `void`, assigned to a variable not declared optional, is ``Cannot use
an expression which produces `void` as the value of a variable not declared with
`?`.``

#### NotAccepted

Problem: `core.problem.NotAccepted@1 { guardName :: ?Symbol,
className :: Symbol, span :: ?Span }`.

* ``The value must be accepted by `<guardName>`; got a value of class
  `<className>`.``
* ``The value must be accepted by the guard made at `<span>`; got a value of
  class `<className>`.``
* ``The value must be accepted by the guard; got a value of class
  `<className>`.``

A guard's `assertAccepts()` given an item it does not accept (see
[classes](../runtime/class.md#methods) and [guards](../runtime/guards.md)):
_guardName_ is the guard's name (for a class, the class's name; for an unnamed
built-in guard with no `span:`, its neutral kind name); _span_, used when a
built-in guard was given a `span:` and no `name:`, is rendered in its
without-text [location form](../runtime/errors.md) (`<path>@<start>+<length>`).

#### NotCallable

Problem: `core.problem.NotCallable@1 { className :: Symbol }`.

* ``Cannot call a value of class `<className>`.``

A call of a value whose class cannot be called: the method `op ()` is not one of
its methods, reported in words for a call. (The same method call written `."op
()"(...)` reports [`ClassLacksMethod`](#classlacksmethod) instead.) An argument
which a built-in method calls, as `forEach` calls its function, is reported so
too if it cannot be called, located at the argument (see
[callables](../runtime/function.md#callables)): `[1].forEach(5)` is `` Cannot
call a value of class `Int`. ``

#### NotConstructable

Problem: `core.problem.NotConstructable@1 { className :: Symbol }`.

* ``Cannot make an instance of class `<className>` with `new`.``

A `new` of a class which makes no instances that way (see
[construction](../runtime/class.md#construction)): an abstract class (`Any`,
`Value`, `Object`), a data type's class, a class of objects only the system
makes, or a metaclass.

#### NotConvertible

Problem: `core.problem.NotConvertible@1 { className :: Symbol,
toClassName :: Symbol }`.

* ``Cannot convert a value of class `<className>` to class `<toClassName>`.``

The [coercion operator](./operators.md#the-coercion-operator-as) `as` (or the
intrinsics object's method `infix as`), when neither the value's method `op as`
nor the target class's method `op as from` converts the value; and a spread of a
value which does not convert to an `array` (or, for a record or keyword spread,
a `record`), located at the spread's expression (see [spreads and
`as`](./operators.md#spreads-and-as)): ``Cannot convert a value of class
`String` to class `Int`.``

#### NotConvertibleExactly

Problem: `core.problem.NotConvertibleExactly@1 { className :: Symbol,
toClassName :: Symbol, why :: String }`.

* ``Cannot convert a value of class `<className>` to class `<toClassName>`:
  <why>.``

A coercion between `int` and `float` which is not exact: a `float` which is not
integral, or is `nan` or an infinity, to `int`; or an `int` which a `float` does
not hold exactly, to `float`.

#### NotExtendable

Problem: `core.problem.NotExtendable@1 { className :: Symbol, sealed :: ?Boolean
}`.

* ``Cannot extend class `<className>`: it is final.``
* ``Cannot extend class `<className>`: it is sealed.``

A class statement's `extends` which gives a class no class may extend (see
[subclasses](./classes.md#subclasses)): one declared `final`, a built-in class
but `Object`, or a metaclass, which are final; or `Value`, `Any`, `DataFormat`,
or `InputStream`, which are sealed (their subclasses are the built-in ones
alone), for which _sealed_ is `true`.

#### NotHashable

Problem: `core.problem.NotHashable@1 { className :: Symbol, algorithm :: Symbol
}`.

* ``Cannot hash a value of class `<className>` with `<algorithm>`.``

`.hash()` on a value the algorithm is not defined for, as `sha256` is defined
only for `blob`, and `fid1` only for data: _className_ is then the class of the
[identity-bearing object](../runtime/README.md#identity-bearing-objects) the
walk reached, which may be inside the value hashed.

#### NotIndexable

Problem: `core.problem.NotIndexable@1 { className :: Symbol }`.

* ``Cannot index a value of class `<className>`.``

A bracket form on a value whose class does not take one: the method `op []` is
not one of its methods, reported in words for the bracket form. (The same method
call written `."op []"(key)` reports [`ClassLacksMethod`](#classlacksmethod)
instead.)

#### NotSliceable

Problem: `core.problem.NotSliceable@1 { className :: Symbol }`.

* ``Cannot slice a value of class `<className>`.``

A [slice
form](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls), or a
call of the method `op [..]` or `op [..!]`, on a value whose class has no such
method (one which is not an array, a string, or a `blob`).

#### NotWellFormed

Problem: `core.problem.NotWellFormed@1 { formatName :: ?Symbol,
message :: String, path :: ?String, line :: ?Int, column :: ?Int }`.

* `<path>:<line>:<column>: <message>`
* `<line>:<column>: <message>`
* `<message>`

A syntax error: of the program's own text, or raised by a data format a program
calls. The message carries its own location. See [syntax
errors](#syntax-errors).

#### ObjectLacksMethod

Problem: `core.problem.ObjectLacksMethod@1 { form :: Symbol,
objectName :: ?Symbol, name :: ?Symbol }`.

* ``Cannot get `.<name>` of `<objectName>`: it has no such getter.``
* ``Cannot call `.<name>()` on `<objectName>`: it has no such method.``
* ``Cannot index `<objectName>`: it has no method `op []`.``
* ``Cannot call `<objectName>`: it has no method `op ()`.``
* ``Cannot slice `<objectName>`: it has no method `<name>`.``
* ``Cannot call `.<name>()` on an object which has no such method.``

When the receiver is an [`object`](../runtime/object.md), a method it lacks is
reported of the object, by its name (where any other value's is reported of its
class): `` Cannot get `.<name>` of `<objectName>`: it has no such getter. ``, ``
Cannot call `.<name>()` on `<objectName>`: it has no such method. ``, `` Cannot
index `<objectName>`: it has no method `op []`. ``, and `` Cannot call
`<objectName>`: it has no method `op ()`. `` (a call of an object which is not a
function). An object with no name is not named: `` Cannot call an object which
has no method `op ()`. ``, and likewise for the others.

#### ObjectNotReady

Problem: `core.problem.ObjectNotReady@1 { className :: Symbol,
static :: ?Boolean }`.

* ``Cannot use an object of class `<className>` before its construction is
  complete.``
* ``Cannot use class `<className>` before its initialization is complete.``

A use of an object of a user-defined class before it is
[ready](./initialization.md#readiness), before `new` returns it: a call of one
of its methods (a getter included), or of `super.<name>` on it. Or, with
_static_ `true`, a use of a user-defined class before it is ready, before its
static initialization is complete: a call of one of its static methods, or a
read of its private static state from outside its own static code. An object or
class whose initialization failed is never ready. Located at the use.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### OperandClassesDiffer

Problem: `core.problem.OperandClassesDiffer@1 { verb :: String,
firstClassName :: Symbol, secondClassName :: Symbol }`.

* ``Cannot <verb> a value of class `<firstClassName>` and one of class
  `<secondClassName>`.``

An [arithmetic operator](./operators.md#arithmetic-operators) (`+`, `-`, `*`,
`/`, `%`, or `**`, which call the intrinsics object's methods of those names
with `infix ` before them, and so the first operand's method `op +`, `op -`, `op
*`, `op /`, `op %`, or `op **`) of two values of different classes, the first
operand's class named first: _verb_ is `add`, `subtract`, `multiply`, `divide`,
`take the remainder of`, or `exponentiate`. A [bitwise
operator](./operators.md#bitwise-operators) (`<<`, `>>`, `&`, `^`, or `|`)
reports the same way, _verb_ being `shift` (for `<<` and `>>`), `bitwise-and`,
`bitwise-xor`, or `bitwise-or`. So `1 + 1.5` reports ``Cannot add a value of
class `Int` and one of class `Float`.`` A first operand whose class has no such
method reports the error of a method call of a method its class does not have:
`"a" + 1` reports ``Cannot call `."op +"()` on a value of class `String`.``

#### OptionExcluded

Problem: `core.problem.OptionExcluded@1 { subject :: Symbol, key :: Symbol,
other :: String }`.

* ``Cannot use the print option `<key>` with `<other>`.``
* ``Cannot use the keyword argument `<key>` with `<other>`.``

An option used with another it cannot be used with. _other_ is the other option
as the message writes it (`layout: @compact`).

#### OptionNegative

Problem: `core.problem.OptionNegative@1 { subject :: Symbol, key :: Symbol,
value :: Int }`.

* ``Print option `<key>` must not be negative; got `<value>`.``
* ``Keyword argument `<key>` must not be negative; got `<value>`.``

An option which is a count, given an `int` less than 0.

#### OptionNotForFormat

Problem: `core.problem.OptionNotForFormat@1 { subject :: Symbol, key :: Symbol,
formatName :: Symbol }`.

* ``Cannot use the print option `<key>` with the format `<formatName>`.``
* ``Cannot use the keyword argument `<key>` with the format `<formatName>`.``

An option which the format in use does not take.

#### OptionNotWellFormed

Problem: `core.problem.OptionNotWellFormed@1 { subject :: Symbol, key :: Symbol,
expected :: String, why :: String }`.

* ``Print option `<key>` must be <expected>: <why>``
* ``Keyword argument `<key>` must be <expected>: <why>``

An option of the right class which is not well-formed as what it takes. _why_ is
what is wrong, a sentence of its own.

#### OptionUnknown

Problem: `core.problem.OptionUnknown@1 { subject :: Symbol, key :: Symbol }`.

* ``Unknown print option: `<key>`.``
* ``Unknown keyword argument: `<key>`.``

An option key which is not one of the options.

#### OptionWrongClass

Problem: `core.problem.OptionWrongClass@1 { subject :: Symbol, key :: Symbol,
expected :: [...Symbol], className :: Symbol }`.

* ``Print option `<key>` must be a `<expected>`; got a value of class
  `<className>`.``
* ``Keyword argument `<key>` must be a `<expected>`; got a value of class
  `<className>`.``

An option of a class it does not take. _subject_ is what the options are of;
_expected_ lists the classes the option takes.

#### OptionWrongValue

Problem: `core.problem.OptionWrongValue@1 { subject :: Symbol, key :: Symbol,
expected :: String, actual :: String }`.

* ``Print option `<key>` must be <expected>; got <actual>.``
* ``Keyword argument `<key>` must be <expected>; got <actual>.``

An option of the right class which is not a value it takes. _expected_ and
_actual_ are the phrases the message reads.

#### PartWrongClass

Problem: `core.problem.PartWrongClass@1 { part :: String,
expected :: [...Symbol], className :: Symbol }`.

* ``<part> must be a `<expected>`; got a value of class `<className>`.``

A part of a construct whose result is of a class it does not take. A call whose
message is made as it runs, and the [method
`message`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#message),
report positional arguments which are not an `array` as `Arguments`, and keyword
arguments which are not a `record` as `Keyword arguments`, at that expression
(or the call); and an application of a message reports a message which is not a
`message` as `Message to apply`, at the message: `[1](*1)` reports `` Message to
apply must be a `Message`; got a value of class `Int`. `` (A spread is not such
a part: an argument spread, an array or record literal's spread, and a keyword
spread convert a value of another class with the intrinsics object's `infix as`
first, so `f(...1)`, `[...1]`, and `{ ...1 }` report the conversion's error,
``Cannot convert a value of class `Int` to class `Array`.`` or ``…to class
`Record`.``, at the spread's expression; see [spreads and
`as`](./operators.md#spreads-and-as). Called directly, `concat` and `overlay`
convert nothing: `[1].concat(2)` reports `` Argument 1 of `.concat()` must be an
`Array`; got a value of class `Int`. `` at the argument. An array or record
literal's computed keys and hole counts are arguments of the methods the literal
desugars to, whose own messages report them: `{ (1): 1 }` reports `` Argument 1
of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`. ``,
at the argument.) The [method
`pickle`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#pickle)
reports a tag which is not a `symbol` the same way, as `Pickle tag`, at the
call: `#(1)(2)` reports `` Pickle tag must be a `Symbol`; got a value of class
`Int`. `` So does the [method
`message`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#message)
a name which is not a `symbol`, as `Message name`: `#.(1)()` reports `` Message
name must be a `Symbol`; got a value of class `Int`. `` An
[`if`](./blocks.md#if)'s test which produces a value other than a `boolean`
reports `If test`, at the test: `if (1) { => 2 }` reports `` If test must be a
`Boolean`; got a value of class `Int`. `` A [vat](../runtime/vats.md)'s `init()`
reports a grant which is not a `record`, where its program takes it through the
names it uses free, as `The vat's grant`, at the call.

#### PrintFormatUnknown

Problem: `core.problem.PrintFormatUnknown@1 { name :: Symbol }`.

* ``Unknown print format: `<name>`.``

A print format name which names none.

#### PrintLayoutUnknown

Problem: `core.problem.PrintLayoutUnknown@1 { name :: Symbol }`.

* ``Unknown print layout: `<name>`.``

A print layout name which names none.

#### QuantUnitNotWritable

Problem: `core.problem.QuantUnitNotWritable@1 { formatName :: Symbol,
unit :: Symbol }`.

* ``Cannot write the quant unit `<unit>` as <formatName>.``

Writing a `quant` whose unit the format cannot write (see [FVAL1 encoding
errors](#fval1-encoding-errors)).

#### ReadFailed

Problem: `core.problem.ReadFailed@1 { why :: String }`.

* `Cannot read: <why>.`

A tool's own input failing, which the tool names before the message (see [In
`fvi`](#in-fvi)). _why_ is what went wrong.

#### ReadSplitUnknown

Problem: `core.problem.ReadSplitUnknown@1 { name :: Symbol }`.

* ``Unknown read split: `<name>`.``

A read split name which names none.

#### RecordKeyWrongClass

Problem: `core.problem.RecordKeyWrongClass@1 { className :: Symbol }`.

* ``Record key must be a `Symbol` or a `String`; got a value of class
  `<className>`.``

A bracket form on a record whose key is neither a symbol nor a string. (A
record's keys are symbols; a string names the key of the same name.)

#### SliceBoundNotInt

Problem: `core.problem.SliceBoundNotInt@1 { bound :: Symbol, className :: Symbol
}`.

* ``Slice <bound> must be an `Int`; got a value of class `<className>`.``

A slice of an array, string, or `blob` whose start or end is not an `int`.
Located at that bound.

#### SliceEndBeforeStart

Problem: `core.problem.SliceEndBeforeStart@1 { start :: Int, end :: Int }`.

* ``Slice end must not be less than its start (`<start>`); got `<end>`.``

A slice whose end is less than its start, with either separator (so an inclusive
slice is never empty, and an exclusive one is empty where the two are equal).
Located at the end.

#### SliceStartNegative

Problem: `core.problem.SliceStartNegative@1 { start :: Int }`.

* ``Slice start must not be negative; got `<start>`.``

A slice whose start is less than `0`. Located at the start.

#### StreamClosed

Problem: `core.problem.StreamClosed@1 { objectName :: ?Symbol, kind :: Symbol
}`.

* ``Cannot read from `<objectName>`: it is closed.``
* ``Cannot write to `<objectName>`: it is closed.``
* `Cannot read from an input stream: it is closed.`

A read of an input stream, a rewind of one to a
[`StreamMark`](../../../src/flan-system/skeletons/core/base/StreamMark.flan#rewind),
or a print or write to an output stream, where the stream is
[closed](../../../src/flan-system/skeletons/core/base/OutputStream.flan#close):
by the program, or by the evaluating context, as a tool closes stdin once it has
read it itself (see [input streams](../runtime/streams.md#input-streams)).
Located at the method call.

#### StreamNotRewindable

Problem: `core.problem.StreamNotRewindable@1 {}`.

* ``Method `.reader()` needs a `RewindableInputStream`: wrap the stream with
  `new RewindableInputStream(stream)`, or use `.readToEnd()`.``

A [data format](../runtime/data-formats.md) `.reader()` given a plain
[`InputStream`](../runtime/streams.md#input-streams) instead of a
[`RewindableInputStream`](../runtime/streams.md#rewindable-input-streams). Wrap
the stream with `new RewindableInputStream(stream)`, or use `.readToEnd()` to
read the whole rest of the input. Located at the call.

#### StreamReadFailed

Problem: `core.problem.StreamReadFailed@1 { objectName :: ?Symbol, why :: String
}`.

* ``Cannot read from `<objectName>`: <why>.``
* `Cannot read from an input stream: <why>.`

A read from an [input stream](../runtime/streams.md#input-streams) which failed
in the host. _objectName_ is the stream's name, absent for one with none; _why_
is the host's error code.

#### StreamReadStopped

Problem: `core.problem.StreamReadStopped@1 { objectName :: ?Symbol,
kind :: Symbol }`.

* ``Cannot read from this reader of `<objectName>`: a read of it was stopped.
  Make a new one.``
* `Cannot read from this reader: a read of it was stopped. Make a new one.`
* ``Cannot read from this rewindable stream of `<objectName>`: a read of it was
  stopped. Make a new one.``
* `Cannot read from this rewindable stream: a read of it was stopped. Make a new
  one.`

A read of a [`FormatReader`](../runtime/data-formats.md#formatreader) or
[`RewindableInputStream`](../runtime/streams.md#rewindable-input-streams) which
an [interactive session](../flan-cmd/README.md#interactive-session) closed
because an earlier read of it was stopped partway by a crash or `Ctrl-C`. It can
only come up in an interactive session; the underlying stream (such as `stdin`)
stays open, so making a new wrapper or reader over it works. _kind_ is `reader`
or `stream`, and _objectName_ is the underlying stream's name, absent for one
with none. Located at the method call.

#### SuperLacksMethod

Problem: `core.problem.SuperLacksMethod@1 { className :: Symbol, name :: Symbol
}`.

* ``Cannot call `super.<name>`: class `<className>` has no such method.``
* ``Cannot call `super.<name>()`: class `<className>` has no such method.``

A call on `super`, in a class's code (see
[subclasses](./classes.md#subclasses)), of a method the superclass has none of
(`Object`, for a class with no `extends`): _name_ is the method's, `get <name>`
for a getter call.

#### SymbolTooLong

Problem: `core.problem.SymbolTooLong@1 { max :: Int }`.

* `` `symbol` too long: more than <max> code points. ``

Making, at run time, a `symbol` whose string is longer than a symbol may be (see
[limits](../limits.md)): a record key given by a string, say. A literal or text
that long is a syntax error with the same text.

#### TagNotWritable

Problem: `core.problem.TagNotWritable@1 { formatName :: Symbol, kind :: Symbol,
tag :: Symbol }`.

* ``Cannot write the <kind> tag `<tag>` as <formatName>.``

Writing a pickle or a hash whose tag the format cannot write: _kind_ is `pickle`
or `hash` (see [FVAL1 encoding errors](#fval1-encoding-errors) and [FVJ1
encoding errors](#fvj1-encoding-errors)).

#### TemplateArrayHasHole

Problem: `core.problem.TemplateArrayHasHole@1 { hole :: Int }`.

* ``Template keyword `array` needs an `array` with no holes; index <hole> is a
  hole.``

A [template](./templates.md#rendering-an-array) hole with the keyword `array`
whose value is an `array` with a hole; _hole_ is the index of the first. Located
at the hole.

#### TemplateArrayMapVoid

Problem: `core.problem.TemplateArrayMapVoid@1 { index :: Int }`.

* ``Template keyword `array`'s `map` must give a value; got `void` for index
  <index>.``

A [template](./templates.md#rendering-an-array) hole with the keyword `array`
whose `map` produced `void` for the element at _index_. Located at the hole.

#### TemplateArrayNotArray

Problem: `core.problem.TemplateArrayNotArray@1 { className :: Symbol }`.

* ``Template keyword `array` needs an `Array`; got a value of class
  `<className>`.``

A [template](./templates.md#rendering-an-array) hole with the keyword `array`
whose value is not an `array`. Located at the hole.

#### TemplateEscapeNotWellFormed

Problem: `core.problem.TemplateEscapeNotWellFormed@1 { piece :: Int,
why :: String }`.

* `Template piece <piece> has an invalid escape: <why>`

A [template](./templates.md)'s literal piece (_piece_, from 0) whose backslash
escapes are not a string's, so that the standard interpolator cannot cook it:
only in an AST made otherwise than by parsing, since parsing reports such an
escape as a syntax error. _why_ is what is wrong, as a string's syntax error
says it.

#### TemplateHoleCount

Problem: `core.problem.TemplateHoleCount@1 { pieces :: Int, holes :: Int }`.

* ``Method `.interpolate()` needs one more piece than holes; got <pieces> and
  <holes>.``

A call of the intrinsics object's method `interpolate` with a count of pieces
(its first argument's elements) which is not one more than its count of holes
(its other arguments), which no template makes. Located at the first argument.
Its other arguments' shapes are checked as any method's are, with ``Argument
<index> of `.interpolate()` must be <what>; got <what it is>.``

#### TemplateKeywordUnknown

Problem: `core.problem.TemplateKeywordUnknown@1 { directive :: ?Symbol,
key :: Symbol }`.

* ``Template directive `<directive>` takes no keyword argument `<key>`.``
* ``A template hole without a directive takes no keyword argument `<key>`.``

A template hole given a keyword argument which its directive does not take;
_directive_ is absent for a hole without one. Located at the hole.

#### TemplateMaxBelowMin

Problem: `core.problem.TemplateMaxBelowMin@1 { min :: Int, max :: Int }`.

* ``Keyword argument `maxWidth` must not be less than `minWidth` (`<min>`); got
  `<max>`.``

A template hole whose `maxWidth` is less than its `minWidth`. Located at the
hole.

#### TemplateQuoteNotString

Problem: `core.problem.TemplateQuoteNotString@1 { className :: Symbol }`.

* ``Template directive `quote` needs a `String`; got a value of class
  `<className>`.``

A template hole with the directive `quote` whose value is not a `string`.
Located at the hole.

#### TemplateUnknownDirective

Problem: `core.problem.TemplateUnknownDirective@1 { directive :: Symbol }`.

* ``Unknown template directive: `<directive>`.``

A [template](./templates.md)'s hole whose directive names none. Located at the
hole.

#### TextTooLong

Problem: `core.problem.TextTooLong@1 { max :: Int }`.

* `Text too long: more than <max> UTF-16 code units.`

Text past this implementation's [limit](../limits.md) on text length. _max_ is
the limit.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ThrowCauseNotError

Problem: `core.problem.ThrowCauseNotError@1 { className :: Symbol }`.

* ``The `cause` of a `throw` must be an `Error`; got a value of class
  `<className>`.``

A braced `throw` whose keyword argument `cause` is not an `Error`. Located at
the `throw`.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ThrowKeywordUnknown

Problem: `core.problem.ThrowKeywordUnknown@1 { key :: Symbol }`.

* ``Cannot use keyword `<key>` in a `throw`: it takes only `cause` and
  `stack`.``

A `Throw` whose `keywords` record has a _key_ other than `cause` and `stack`,
which only an AST built by other means than parsing can give it. Located at the
`throw`.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ThrowStackNotArray

Problem: `core.problem.ThrowStackNotArray@1 { className :: Symbol }`.

* ``The `stack` of a `throw` must be an `Array`; got a value of class
  `<className>`.``

A braced `throw` whose keyword argument `stack` is not an `array`. Located at
the `throw`.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ThrowStackNotWellFormed

Problem: `core.problem.ThrowStackNotWellFormed@1 { why :: String }`.

* ``The `stack` of a `throw` must be an `array` of stack frames: <why>``

A braced `throw` whose keyword argument `stack` is an `array` which is not one
of stack frames, as an `Error`'s [`stack`](../runtime/error.md) is. _why_ is
what is wrong, a sentence of its own. Located at the `throw`.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### ThrowWrongValue

Problem: `core.problem.ThrowWrongValue@1 { className :: Symbol,
braced :: Boolean }`.

* ``Cannot throw a value of class `<className>`: a `throw` takes an `Error` or a
  pickle.``
* ``Cannot throw a value of class `<className>`: the problem of a braced `throw`
  must be a pickle.``

A <code>throw <i>x</i></code> whose value is neither an `Error` nor a pickle
(_braced_ `false`), located at the value; or a braced `throw` whose problem is
not a pickle (an `Error` included; _braced_ `true`), located at the problem.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### UnboundVariable

Problem: `core.problem.UnboundVariable@1 { reference :: String, span :: ?Span
}`.

* ``Unbound variable: `<reference>`.``

A variable with no binding in scope: no
[declaration](./declarations.md#const-declarations) of the name in a statement
before the one it is in (or [function
statement](./functions.md#function-statements) in the run it is in), and none in
the environment, nor an import (the [command-line
prelude](../runtime/imports.md#the-command-line-prelude)'s included, if the
program has it). (`fvi` finds this before evaluating anything and reports it as
a usage error instead, located where the variable first appears.) _reference_ is
the variable as a program writes it: the name, or
<code>#ident("<i>name</i>")</code> for a name which is not an identifier or
which is a reserved word. For a few names, the message adds, before its period,
what to do instead: for `core`, ``; import what is used from a `core:` source,
such as `import { json } from core:dataFormats` ``; for `globals`, ``; use
`args`, `argv`, or `env`, as the vat grants them ``; for `iota`, ``; make an
`iota` with `intrinsics.iota()` ``; and for `exit`, ``; use the vat's own,
`intrinsics.exit` ``. (A name the vat grants, such as `stdout`, is never unbound
in a program which takes its grant through its free names: see
[vats](../runtime/vats.md).) _span_, present where
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
raises it, is the variable's span in the program the vat is made of.

#### UnpairedSurrogateNotPrintable

Problem: `core.problem.UnpairedSurrogateNotPrintable@1 {}`.

* `Cannot print a string with an unpaired surrogate.`

Printing a string which has an unpaired surrogate.

#### VatAlreadyInitialized

Problem: `core.problem.VatAlreadyInitialized@1 {}`.

* `Cannot initialize a vat twice.`

A [vat](../runtime/vats.md)'s `init()` called again: a vat is initialized once.

#### VatEnded

Problem: `core.problem.VatEnded@1 { reason :: String }`.

* `The vat has ended: <reason>`

A call of a [vat](../runtime/vats.md) which has ended, or the call that ended
it: its program called `exit`, or raised an error which ends the run, or the
engine failed. The error's `cause` is an `Error` of the problem which ended the
vat (with the stack of the error which ended it, if one did), and _reason_ is
that problem's message.

#### VatInitFailed

Problem: `core.problem.VatInitFailed@1 {}`.

* `The vat's initialization did not complete.`

What ends a [vat](../runtime/vats.md) whose `init()` raised an error: its
initialization did not complete, so it is in no state to run. The `init()`
raises the error itself; later calls of the vat raise `VatEnded`.

#### VatNotEnded

Problem: `core.problem.VatNotEnded@1 {}`.

* `Cannot reap a vat which has not ended.`

A [vat](../runtime/vats.md)'s `reap()` given a child which has not ended: its
controller ends it first (`end()`), so that ending and reaping stay two acts.

#### VoidResult

Problem: `core.problem.VoidResult@1 {}`.

* ``Cannot return `void` from this function.``

A function with a [named result guard](./functions.md#named-result-guards) whose
body produced `void` at run time (for example, by falling off the end of a
block, or via `=> ?x`, `return ?x`, or `=> void`). Where the parse sees a bare
`return` or a block body with no `=>` result and no `return`, it is a syntax
error instead unless the body plainly throws -- a `throw`, an unnamed block
containing one, or an `if`/`else` or `try` each of whose ways throws, with other
non-finishing bodies not exempt (see [function errors](./functions.md#errors)).

#### VoidUsed

Problem: `core.problem.VoidUsed@1 { use :: String }`.

* ``Cannot use an expression which produces `void` as <use>.``

An expression which [produces `void`](./evaluation.md#producing-void) where a
value is required. _use_ says what the value was for: `the receiver of a getter
call` (or of `a method call`, `a bracket form`, `a call`); `a method argument`,
`a call argument`, `a bracket key`, `a keyword argument` (a plain one, `k: e`);
`the arguments of a call` (or of `a method call`, and so on: those of a call
with an argument spread); ``the value of a `const` ``, ``the value of a `let`
``, and `the value of an assignment`; ``the value of a `break` or `return` ``;
`the result of this block` (a block's unmarked `=>`) and `the result of this
function`; `an if test`; and, from the library's `evaluate()`, `a result`. (The
operands of a comparison operator, a pickle's tag and payload, an array
literal's elements, spreads' operands, and hole counts, and a record literal's
computed keys and values and spreads' operands are method arguments: see
[`intrinsics`](../runtime/intrinsics.md), [arrays](./ast/from-text.md#arrays),
and [records](./ast/from-text.md#records).)

#### WidthUnknown

Problem: `core.problem.WidthUnknown@1 { subject :: Symbol, name :: Symbol }`.

* ``Unknown print width: `<name>`.``

An option naming a width which names none. _subject_ is what the options are of
(see [the problems of options and I/O](#the-problems-of-options-and-io)).

#### WrittenTooDeep

Problem: `core.problem.WrittenTooDeep@1 { max :: Int }`.

* `Cannot write the value: nesting too deep: more than <max> levels.`

Writing a value whose nesting is deeper than this implementation's
[limit](../limits.md#nesting-depth). _max_ is the limit.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

#### WrittenTooLong

Problem: `core.problem.WrittenTooLong@1 { max :: Int }`.

* `Cannot write the value: its text would be more than <max> UTF-16 code units.`

Writing a value whose text would be longer than this implementation's
[limit](../limits.md). _max_ is the limit.

It ends the run (see [errors which end the run](#errors-which-end-the-run)).

<!-- END generated: problem-reference -->

### Errors as values

The runtime errors of [`try` and
`throw`](./try-and-throw.md#errors-as-values-try-and-throw) are a `throw`
of something which is not an `Error` or a pickle
([`ThrowWrongValue`](#throwwrongvalue)), a braced `throw`'s keyword
argument of the wrong kind ([`ThrowCauseNotError`](#throwcausenoterror),
[`ThrowStackNotArray`](#throwstacknotarray),
[`ThrowStackNotWellFormed`](#throwstacknotwellformed)), or of a keyword it
does not take ([`ThrowKeywordUnknown`](#throwkeywordunknown)), each of which
[ends the run](#errors-which-end-the-run); and a problem which is `void`
([`VoidUsed`](#voidused): ``Cannot use an expression which
produces `void` as the problem of a `throw`.``, located at the problem).

An uncaught `Error` itself is reported as a runtime error is, at the span of
its stack's first frame (with no location if its stack is empty), and with
its problem's message: the catalog's for a system problem (an entry above
which names its problem) and the compact `debug` form of any other pickle
(`#my.Oops@1{x:1}`).

**What can be caught**: every `Error` a `throw` throws, and the
system's errors converted to problems, which are the entries above that
name their problem (`Its problem is …`), or which [the problems of options and
I/O](#the-problems-of-options-and-io) list, except those [which end the
run](#errors-which-end-the-run): the errors of values and calls,
such as indexing, keys, slices, method and function arguments and their
counts, keyword arguments, `void` where a value is needed, getters and methods
a value lacks, unbound and non-variable names, and finished breakers; the
errors of arithmetic (operands of different classes, division by zero, a
negative exponent), of comparison (values of different types, `quant`s of
different units), of conversion and coercion (`as`, and spreads), and of
templates' holes; the errors of options, of streams and files, of the
data formats' writing (the encoding errors below), and of hashing; and a
syntax error which a call raises as the program runs, as a data format's
`parse` or `read` does (the problem `NotWellFormed`, see [syntax
errors](#syntax-errors)). The errors which end the run pass through every
`catch`, by design (see [errors which end the
run](#errors-which-end-the-run)), as do a program's own syntax and AST
errors, and the errors found when a program is prepared (an unbound variable
`fvi` finds first, an import of what is not there), which arise before it
runs. Those found in a program a vat is made of are errors of the
[`vats.make()`](../../../src/flan-system/skeletons/core/base/Vats.flan#make)
call, which the making program can catch.

A problem's name for why something failed, and the direction for errors no
`catch` in a vat can catch (below), follow E's broken references: in E, a
reference which breaks (when its vat fails, say) carries a *problem* saying
why (`Ref.optProblem()`), and `whenBroken` reactors elsewhere observe it (see
the manual's [references](../README.md#references)).

**A system problem's payload** is a record of the facts its message is made
from, each a Flan value by what it is: a name (of a type, a class, a method, a
function, a key, an object, or a breaker), or a word from a small fixed set,
is a `symbol`; a count, an index, a position, or a bound is an `int`; words or
a phrase the message reads as is (what an argument must be, say), and a
reference as a program writes it, are a `string`; a list of names is an
`array` of `symbol`s; a yes or no is a `boolean`; and where in a program's
text something is, a span, is a [`Span`](./ast/spans.md), the record an
AST node's span is, `{ path?, start?, length? }`, as a stack frame's `span`
is. A field written with a
`?` (`name?`) may be absent. A name is the bare name: a method's or a getter's
name which is not an identifier is `@"get length"`, say, where its message
writes it as a call in Flan does, `` `."get length"()` ``. A value the problem
is about is described by the name of its class, `className`; what was wanted
instead is `expected` (a list of class names, where classes were wanted), and
a phrase saying what was given instead, where the message reads one, is
`actual`. A conversion's target, being neither, is `toClassName`. A field
which holds the name of something a program has as a value is named for that
thing with `Name` after it, as `className` is: `superclassName`,
`methodName`, `objectName` (an object's, a stream's included),
`breakerName`, `firstClassName` and `secondClassName` (two values' classes,
in order), and a data format's, `formatName` (`formatName: @fval1`). A
field for something which exists only as a name is named for the thing
itself: a pickle's or a hash's `tag`, a `quant`'s `unit`, a `key`, a hash
`algorithm`. A host's error code is a `string` (`why`), its wording the
host's. The problems about one argument of a call share their first fields,
`{ callee, name, index, ... }`: `callee` is `@method` for a method call and
`@function` for a call of a built-in function (whose messages word the call
as `` `<name>()` `` rather than `` `.<name>()` ``), `name` is the method's or
function's name, and `index` the argument's position, counting from 1.

### Errors which end the run

Three kinds of error **end the run**: an error which says a value or text
is past one of the implementation's [limits](../limits.md), the use of an
object, or of a user-defined class, before it is
[ready](./initialization.md#readiness), and a `throw` of what cannot be
thrown. Once one is raised,
the run ends at once, running as little of the program as possible: no
`Error` is made of it, no `catch` catches it, and no `finally` runs on its
way out. Uncaught, each is reported as before. In a vat a program made,
such an error ends the vat, and the controller which made it can catch
that, as a [`VatEnded`](../runtime/vats.md#errors) error whose cause is an
`Error` of the problem.

What is past a stated limit is outside what is promised, and a program which
could catch such an error could make its behavior turn on where one
implementation's limits fall: all bets are off. The runtime errors past the
limits are those of the problems [`IntTooLarge`](#inttoolarge),
[`TextTooLong`](#texttoolong), [`ArrayTooLong`](#arraytoolong),
[`ComparedTooDeep`](#comparedtoodeep), [`WrittenTooDeep`](#writtentoodeep),
and [`WrittenTooLong`](#writtentoolong), each with the field `max`, the
limit, an `int`.

An object which is not ready may outlive the construction which failed to
finish it, and no code which is handed an object should have to defend
against one; so a use of it is the problem
[`ObjectNotReady`](#objectnotready), which ends the run.

A `throw` whose value, or keyword argument, is not what a `throw` takes is
a mistake in the program's text rather than a condition it could handle,
so it is no `Error` a `catch` could mistake for the one meant: the problems
[`ThrowWrongValue`](#throwwrongvalue),
[`ThrowCauseNotError`](#throwcausenoterror),
[`ThrowStackNotArray`](#throwstacknotarray),
[`ThrowStackNotWellFormed`](#throwstacknotwellformed), and
[`ThrowKeywordUnknown`](#throwkeywordunknown) end the run. In a vat a
program made, such a `throw` ends the vat, and its controller sees
`VatEnded`, whose cause is an `Error` of that problem.

The syntax errors past the limits end the run the same way, when a data
format a program calls raises one: `` `int` too large ``, `Array too long`,
`Nesting too deep`, `Payload too long`, and `Token too long` (see [general
and token errors](#general-and-token-errors)). So does a failure of the
engine, such as running out of stack: the problem
[`EngineFailure`](#enginefailure).

The limits themselves are values a program can read, in
[`core:implementation`](../runtime/implementation.md)'s `limits`.

### The problems of options and I/O

The errors of options (print options, `--tty`, and keyword arguments), of
streams and files, and of reading share some fields. The field `subject` says what the options are of, as the
message words it: `@print` (`Print option`), `@keyword` (`Keyword
argument`), or another name (`@tty`, `The tty option`). The field `why`
holds what a host said went wrong, its error code alone (`EIO`, `ENOENT`):
its wording is the host's, not the catalog's.

Those problems are [`OptionWrongClass`](#optionwrongclass),
[`OptionWrongValue`](#optionwrongvalue),
[`OptionNotWellFormed`](#optionnotwellformed),
[`OptionNegative`](#optionnegative), [`OptionNotForFormat`](#optionnotforformat),
[`OptionExcluded`](#optionexcluded), [`OptionUnknown`](#optionunknown),
[`ColorUnknown`](#colorunknown), [`WidthUnknown`](#widthunknown),
[`PrintFormatUnknown`](#printformatunknown),
[`PrintLayoutUnknown`](#printlayoutunknown),
[`ReadSplitUnknown`](#readsplitunknown),
[`BorderWithoutWidth`](#borderwithoutwidth),
[`UnpairedSurrogateNotPrintable`](#unpairedsurrogatenotprintable),
[`StreamReadFailed`](#streamreadfailed), [`FileOpenFailed`](#fileopenfailed),
and [`ReadFailed`](#readfailed).

### FVAL1 encoding errors

Writing a value as FVAL1 is a runtime error for a value with a pickle tag
outside the [type tag syntax](../data-model/README.md#tags)
(<code>(<i>prefix</i>.)&#42;<i>name</i>@<i>version</i></code>): one with no
version, such as `widget` or `com.example.Draft`, or one which only the quoted
syntax can write; and for one with a hash tag outside the [tag
syntax](../data-model/README.md#tags)
(<code>(<i>prefix</i>.)&#42;<i>name</i>(@<i>version</i>)?</code>, the version
required when there is a prefix), or with a `quant` unit outside the tag syntax.
The [`debug` form](../formats/debug.md) writes all of them. The message has a
location only when it comes from a method call, such as a data format's `write`:

* `` Cannot write the pickle tag `<tag>` as FVAL1. `` -- A pickle's tag. Its
  problem is `core.problem.TagNotWritable@1 { formatName :: Symbol, kind ::
  Symbol, tag :: Symbol }`, with `formatName: @fval1` and `kind: @pickle`.
* `` Cannot write the hash tag `<tag>` as FVAL1. `` -- A hash's algorithm tag.
  Its problem is `core.problem.TagNotWritable@1 { formatName :: Symbol, kind ::
  Symbol, tag :: Symbol }`, with `formatName: @fval1` and `kind: @hash`.
* `` Cannot write the quant unit `<unit>` as FVAL1. `` -- A `quant`'s unit. Its
  problem is `core.problem.QuantUnitNotWritable@1 { formatName :: Symbol,
  unit :: Symbol }`, with `formatName: @fval1`.
* `` Cannot write a value of class `<class>` as FVAL1. `` -- An
  [identity-bearing object](../runtime/README.md#identity-bearing-objects),
  which is not data: _class_ is `Iota` or the class of an object. Its problem
  is `core.problem.ClassNotWritable@1 { formatName :: Symbol, className ::
  Symbol }`, with `formatName: @fval1`.

### FVJ1 encoding errors

Writing a value as [FVJ1](../formats/fvj1.md) is a runtime error for a value
with a tag the format cannot carry, and for a `quant` it has no form for. The
message has a location only when it comes from a method call:

* `` Cannot write the pickle tag `<tag>` as FVJ1. `` -- The tag is outside the
  [type tag syntax](../data-model/README.md#tags), as for FVAL1 above. The names
  of FVJ1's own forms (`hole`, `object`, `quote`), having no version, are errors
  this way. Its problem is `core.problem.TagNotWritable@1 { formatName ::
  Symbol, kind :: Symbol, tag :: Symbol }`, with `formatName: @fvj1` and
  `kind: @pickle`.
* `` Cannot write a value of class `<class>` as FVJ1. `` -- An
  [identity-bearing object](../runtime/README.md#identity-bearing-objects), as
  for FVAL1 above. Its problem is `core.problem.ClassNotWritable@1 {
  formatName :: Symbol, className :: Symbol }`, with `formatName: @fvj1`.
* ``Cannot write a pickle tagged `<tag>` as FVJ1: the tag conflicts with
  an FVJ1 standard type.`` -- The tag is one of
  the standard types that stand for another type here (`BigInt@1`,
  `Bytes@1`, `Hash@1`, `SpecialNumber@1`, `Symbol@1`, and `Undefined@1`),
  which read back as a value of that type rather than as a pickle.
  Its problem is `core.problem.Fvj1TagIsStandardType@1 { tag }`.
* `` Cannot write a pickle tagged `<tag>` as FVJ1: <problem> `` -- The tag
  is one of the [standard pickle
  tags](../data-model/standard-pickle-tags.md), whose pickles FVJ1 writes
  as the tag's state, and the payload is not one the tag takes. _problem_
  is one of the [payload problems](#payload-problems).
  Its problem is `core.problem.Fvj1PayloadInvalid@1 { tag, detail }`,
  `detail` a string, the payload problem as the message reads it.
* `` Cannot write a pickle tagged `<tag>` as FVJ1: the tag is FVJ1's form of
  a `quant`, written `#quant[<unit>: <int>]`. `` -- The tag is FVJ1's tag of
  one of the [standard quant units](../data-model/quant.md#overview-and-semantics)
  (`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1`),
  which reads back as a `quant` rather than as a pickle. _unit_ is the
  unit whose tag it is.
  Its problem is `core.problem.Fvj1TagIsQuantForm@1 { tag :: Symbol, unit ::
  Symbol }`.
* `` Cannot write the hash tag `<tag>` as FVJ1. `` -- A hash's algorithm tag
  outside the [tag syntax](../data-model/README.md#tags), as for FVAL1 above.
  Its problem is `core.problem.TagNotWritable@1 { formatName :: Symbol, kind ::
  Symbol, tag :: Symbol }`, with `formatName: @fvj1` and `kind: @hash`.
* `` Cannot write a `quant` with the unit `<unit>` as FVJ1: FVJ1 has a form only
  for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`. `` -- A
  `quant` whose unit is not one of the standard quant units.
  Its problem is `core.problem.Fvj1QuantUnitUnsupported@1 { unit, units }`,
  `units` an array of the standard units.
* `` Cannot write a `quant` with the unit `<unit>` as FVJ1: expected an `Int`;
  got a value of class `Float`. `` -- A `quant` under one of the standard
  quant units whose value is a `float`.
  Its problem is `core.problem.Fvj1QuantValueNotInt@1 { unit, className }`.

#### Payload problems

What is wrong with the payload of a pickle under a [standard pickle
tag](../data-model/standard-pickle-tags.md), as the FVJ1 encoding error
above states it. The payload is
checked in this order, and the first problem found is the one reported: its
class; each property, in key order, for whether the tag allows it and then for
its class; each required property, for its presence; `algorithm`, for being
non-empty; and then, for `Unavailable@1`, the reason, the error kind, and
which properties go with the reason. The problems:

* `` expected a `Record`; got a value of class `<class>`. `` -- The payload
  is not of the class the tag takes.
* `` unexpected property `<key>`. ``
* `` `<key>` must be <expected>; got a value of class `<class>`. `` --
  _expected_ is the class the property takes, with its article: ``a
  `String` `` or ``a `Blob` ``.
* `` missing property `<key>`. ``
* `` `<key>` must be non-empty. `` -- An empty `KeyPair@1` algorithm.
* `` Unknown unavailable reason: `<reason>`. ``
* `` Unavailable reason `error` requires an error kind. ``
* `` Unknown unavailable error kind: `<kind>`. ``
* `` Unavailable reason `<reason>` does not take an error kind. ``
* `` Unavailable reason `<reason>` does not take a message. ``

### JSON encoding errors

Writing a value as [JSON](../formats/json.md) is a runtime error for a value
JSON has no form for; nothing is converted (death before confusion). The message
has a location only when it comes from a method call:

* `` Cannot write a value of class `<class>` as JSON. `` -- The class's values
  have no JSON form: `Int` (JSON has only floats), `Undefined`, `Symbol`,
  `Blob`, `Hash`, `Pickle`, `Iota`, and the classes of objects. Its problem is
  `core.problem.ClassNotWritable@1 { formatName :: Symbol, className ::
  Symbol }`, with `formatName: @json`.
* `` Cannot write the float `<text>` as JSON. `` -- The float is `nan`,
  `infinity`, or `-infinity`, which JSON has no number for.
  Its problem is `core.problem.JsonFloatNotWritable@1 { text :: String }`,
  `text` the float as Flan writes it.
* `Cannot write an array with holes as JSON.`
  Its problem is `core.problem.JsonHolesNotWritable@1 {}`.

## In `fvi`

The `fvi` tool names each input (`stdin`, a file path, or
<code>--read-value #<i>N</i></code>) as the source path, and reports a
language-level error on stderr as one line, which begins with where the error
is: for a syntax error in the input,
<code><i>source</i>:<i>line</i>:<i>column</i>: <i>message</i></code>; and for a
runtime error, <code><i>source</i>:
<i>program</i>:<i>line</i>:<i>column</i>-<i>endColumn</i>: <i>message</i></code>
(or <code>-<i>endLine</i>:<i>endColumn</i></code> for a part which crosses
lines; see [Runtime errors](#runtime-errors)), where _program_ is `program`, or
the program file's path, and the lines and columns are of the program's text
(with `--no-read`, there is no <code><i>source</i>: </code>). A program that
does not parse is a usage error, reported as
<code>program:<i>line</i>:<i>column</i>: <i>message</i></code>, and one which
mentions a variable that nothing binds as
<code>program:<i>line</i>:<i>column</i>-<i>endColumn</i>: <i>message</i></code>,
the variable's extent; in both, with the file's path in place of `program` when
the program is loaded from a file (`--load-from`), and with no pointer to
`--help`, which is for errors in the options. An input whose read fails partway,
as with an I/O error, is reported at the input, as <code><i>source</i>: Cannot
read: <i>code</i>.</code>, where _code_ is the host's error code alone, such as
`EIO`; a file an option names (`--load-from`, <code>--tty=@<i>path</i></code>)
is reported the same way, as that option's usage error (<code>fvi: --load-from:
<i>path</i>: Cannot read: <i>code</i>.</code>). A message with a position to
cite has no `fvi:` before it; `fvi:` begins only those with nothing to locate,
such as a usage error in the options or a file that cannot be opened (<code>fvi:
<i>path</i>: Cannot open file: <i>code</i>.</code>, with the host's error code
alone, such as `ENOENT`, or `Cannot open file.` if the host gives none). See the
[`fvi` manual](../fvi/README.md).
