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
one of the texts in the [syntax error catalog](#syntax-error-catalog) below.
When the text came from a named source, such as a file, the message begins
with that name and a colon instead: <code><i>path</i>:<i>line</i>:<i>column</i>:
<i>message</i></code>. The location (path if any, line, and column) is also
available to a program as data, apart from the message.

A syntax error which a data format raises as a program runs (its `parse` or
`read`, see [data formats](../runtime/data-formats.md)) is an
[`Error`](./try-and-throw.md#errors-as-values-try-and-throw) a `catch` catches.
Its
problem is `core.problem.NotWellFormed@1 { format?, message, path?, line?,
column? }`: `format` the format's name (`@fval1`, `@flanCode`, ...), `message`
the text from the catalog below, and `path`, `line`, and `column` where in the
text it is, as the message gives them (each absent where the message has no
such part). Its message is the syntax error's, location and all, and it is
reported uncaught by that message alone, as it always was, not at a place in
the program; its stack's first frame is the call which raised it.

```
$ fvi --no-read --write-format=compact 'try { => dataFormats.fval1.parse("[") } catch (e) { => e.problem }'
#core.problem.NotWellFormed@1{column:2,format:@fval1,line:1,message:"Expected a value.",path:"text"}
```

### Tokens

Text is read as a sequence of **tokens**, and a syntax error is about a token
(or about the end of the text, where a token was required). The tokens of
ordinary syntax are:

* Punctuation: `[`, `]`, `{`, `}`, `(`, `)`, `,`, `:`, `*`, `.`, and `#`;
  and, in a program, `...`, which begins a [spread
  entry](./expressions.md#expressions): three dots in a row are one `...` token,
  tried ahead of a `.`, so `....x` is `...` and `.x`, and `....5` is `...`
  and the number `.5`. In FVAL1 text there is no `...` token, and three dots
  are three `.` tokens.
* A number: a sign, if it begins with one, and the longest run of digits,
  letters, `_`, and `.`, starting with a digit or a `.` followed by a digit;
  plus, right after a decimal exponent's `e` or `E`, a sign and the run
  after it. A `+` or `-` anywhere else ends the number, so `1+1` is the two
  number tokens `1` and `+1`. It is classified afterward, so `1x`
  and `1.0_` are number tokens which are not valid numbers. In a program, a
  sign begins a number only directly before a digit, a `.` and a digit, or
  the word `infinity` or `nan`; any other `+` or `-` there is a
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

### Syntax error catalog

Each entry gives the message template, with `<...>` standing for a part filled
in from the text, and states when it arises and where it is located. Backticks
are part of the text. Every message ends with a period.

A literal taken from the text or the value (a token, a word, a name, a key)
appears in a message between backticks, as is. Where a message shows a value
whose type may vary, the value's rendering in Flan's own syntax goes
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
    program, only after a `void` entry, the other values being expressions
    (below).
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
    `` `,` or `)` `` after a method call's or a call's argument; and, after an
    expression among the entries of a compound literal (an array element, a
    hole count, a record value, or a spread entry's expression),
    `` `,` or `]` `` in an array and `` `,` or `}` `` in a record.
  * `a value` -- where a value is required (for example after `:` in a record
    property) but the text ends.
  * `an identifier or a string` -- after `.` in an expression, where the
    name may be either.
  * `an identifier` -- where an identifier is required: after `@` in a
    symbol, when no word character or `"` follows. The symbol case is
    `Expected an identifier.` located just past the `@`, whatever follows,
    since the name must immediately follow the `@` to be part of the
    symbol. Also after `const`, where a
    [declaration](./declarations.md#const-declarations)'s name is required and
    what is there is not a word; and in a [class](./classes.md)'s body,
    after `public` or `fn`, where a method's or a helper function's name
    is required.
  * `` `=` `` -- after the name in a declaration.
  * `` `class` `` -- after `final`, which begins a class statement only.
  * ``a class member (`const`, `constructor`, `public`, `fn`, or `static`)
    or `}` `` -- in a [class](./classes.md)'s body, where a member or the
    body's end is required.
  * ``a static member (`const`, `public`, `fn`, or `{`) after `static` `` --
    in a class's body, after `static`.
  * `a number` -- where a number is required: the count in <code>void &#42;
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
* `A template hole must begin with its value.` -- A template's hole with
  nothing in it, or whose first argument is a keyword argument. Located at
  the hole's `$`.
* `A template hole holds one value, then any keyword arguments.` -- A
  template's hole with a second argument which is not a keyword argument.
  Located at the hole's `$`.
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
* ``Control character `\u{<hex>}` cannot appear in a template.`` -- The same
  control characters as in a string, raw in a
  [template](./templates.md#templates)'s text, which has no escapes. Located
  at the character.
* <code>Cannot begin a line of a multi-line template with <i>count</i>
  backticks; the template opens with <i>opening</i>.</code>, ``Cannot use `-` to
  end a multi-line template with no lines.``, and `Cannot begin a line of a
  multi-line template without the indentation of its closing backticks.` -- The
  multi-line string's errors above, for a multi-line template, located
  likewise (with ``with `-` and <count> backticks`` where a `-` is directly
  before the run).
* ``A declared hole marker must be two or more `$`.`` -- A multi-line
  [template](./templates.md#templates)'s opening backticks followed by a
  single `$`. Located at the `$`.
* ``Cannot use a spread as a template hole's value.`` -- A template's hole
  whose value is a spread. Located at the `...`.
* `Unterminated doc comment.` -- A [doc comment](./doc-comments.md#doc-comments)
  with no line which begins with its closing run of dashes. Located at the
  end of the text.
* <code>Cannot begin a line of a doc comment with <i>count</i> dashes; the doc
  comment opens with <i>opening</i>.</code> -- A line of a doc comment begins,
  after any spaces and tabs, with a longer run of dashes than the doc comment
  opens with. Located at the run.
* `A line of a doc comment must match the indentation of its closing
  dashes.` -- A line of a doc comment which holds more than spaces and tabs
  does not begin with the indentation of the closing run. Located at the
  start of the line.
* ``Cannot have control character `\u{<hex>}` in a doc comment.`` -- A
  control character other than a tab in a doc comment, which has no
  escapes. Located at the character.
* ``Unexpected doc comment; a doc comment documents a file, a file-level
  `const`, `let`, function, or class statement, a class's member, or a
  function's parameter.`` -- A
  doc comment where none may be: within an expression; in a block; before
  an import, a `=>` statement, a `?` statement, an expression statement, or
  an assignment; before a class's constructor; or, at the top of a program,
  before anything but a declaration, a function statement, or a class
  statement, unless it is first in the program
  with a blank line after it (the file's). Located at the doc comment.
* `Cannot have a blank line between a doc comment and what it documents.`
  -- A doc comment followed by a blank line, but for the file's, first in a
  program. Located at the doc comment.
* `Cannot have a comment between a doc comment and what it documents.` --
  A doc comment with a comment between it and what follows it. Located at
  the doc comment.
* `A doc comment must be followed by what it documents.` -- A doc comment
  followed by nothing it can document: the end of the text, a `)` closing a
  parameter list, or another doc comment. Located at the doc comment.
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
* ``Invalid record key: `<word>`.`` -- An unquoted record key (a word or number
  token) which is neither in the tag syntax nor a minimal whole number, such
  as `01`, `a.b` (a prefixed name with no version), or `a@0`.
* `` Duplicate key: `<key>`. `` -- A record literal naming one key twice,
  however it is written: `{ a: 1, "a": 2 }`. Located at the first key which
  repeats an earlier one. The check is made when the record's closing `}` is
  read, so any syntax error before that point, a duplicate key in a nested
  record included, is the one reported. (A Flan record literal with an
  expression or a `void` entry in it may repeat a key, the later winning;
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
* ``Cannot use the pickle tag `<tag>` in FVAL1: it is not a valid type tag.``
  -- In FVAL1, a pickle tag outside the
  [type tag syntax](../data-model/README.md#tags): any quoted tag
  (`"Odd Tag"`, and `"Abc@1"` too), which Flan reads; or an unquoted one
  with no version, such as `core.DataFormat`, which Flan reads too, or `widget`,
  which Flan reports as the next entry states. _tag_ is as written, quotes
  included. A tag malformed in both syntaxes is `Invalid tag` or `Invalid tag
  version` instead.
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
* ``A slice needs a start, an end, or both; `x[<separator>]` would be `x`
  itself.`` -- A [slice
  form](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
  with neither a start nor an end (`it[..]`, `it[..!]`). _separator_ is
  `..` or `..!`, as written. Located at the separator.
* ``Cannot use a spread in a bracket form; write it in a method call,
  `."op []"(...)`.`` -- A `...` at the start of a
  bracket form's key (`it[...k]`), where an
  [argument spread](./expressions.md#expressions) is not allowed. Located at the
  `...`.
* ``Cannot mix `<operator>` with `<operator>` without parentheses.`` -- An
  expression with binary operators of two
  [clusters](./operators.md#operator-clusters), or with both `as` and
  `instanceof`, and no parentheses to say which operands each takes: `??`
  and a [comparison operator](./operators.md#comparison-operators), in
  either order (`a ?? b :==: c`, `a :==: b ?? c`); the
  [coercion operator](./operators.md#the-coercion-operator-as) `as` and any
  other (`x as Int + 1`, `x as Int instanceof Value`); or the
  [instance-test operator](./operators.md#the-instance-test-operator-instanceof)
  `instanceof` and any other but `&&` and `||` (`x instanceof C == true`,
  `a == b instanceof C`). The operators are named in the order
  written. Located at the second. Also a
  [prefix operator](./operators.md#prefix-operators)'s form as the left
  operand of a comparison, of `as` or `instanceof`, or of `??` (`!a == b`,
  `-x as Float`, `!a ?? b`), which is written with parentheses for the
  meaning wanted
  (`!(a == b)` or `(!a) == b`), and a
  [presence test](./operators.md#the--operator) directly before a `??` (`a?
  ?? b`). Located at the operator after the form.
* ``Cannot use `<operator>` in an operand marked with `?` without
  parentheses.`` -- A binary operator, or a conditional's `?`, in an operand
  marked with a prefix `?`: an
  [optional argument, element, or entry](./expressions.md#expressions), or a
  [marked result or statement](./evaluation.md#producing-void) (`=> ?x`,
  `return ?x`, `?x`), which is one operand, so that what the `?` applies to
  is plain (`f(?a + 1)`, `=> ?a ?? b`). It is written `f(?(a + 1))`,
  `=> ?(a ?? b)`. Located at the operator.
* ``Cannot use `<token>` after a `?` test without parentheses.`` -- A `.`,
  `[`, or `(` directly after a [presence test](./operators.md#the--operator)
  (`x?.y`, `x?[0]`, `x?(1)`), which ends its operand: `x?.y` would call `y`
  on the test's `boolean`. It is written `(x?).y`. A `[` or `(` after a `?`
  begins a conditional's second part, so for those the error is reported
  when the conditional's `:` is missing. Located at the `.`, `[`, or `(`.
* ``Cannot use a signed operand as the base of `**` without parentheses.``
  -- A base of the [arithmetic operator](./operators.md#arithmetic-operators)
  `**` (its first operand) which begins with a sign or a
  [prefix operator](./operators.md#prefix-operators), outside parentheses:
  `-2 ** 2`, `+2 ** 2`, `-a ** 2`, `2 ** -a ** 2`. `-2 ** 2` reads as the
  negation of `2 ** 2`, but would be `(-2) ** 2`; it is written
  `(-2) ** 2` or `-(2 ** 2)`. Located at the `**`.
* `Cannot chain comparison operators.` -- A second
  [comparison operator](./operators.md#comparison-operators) after the two
  operands of a first (`a :==: b :==: c`, `a < b < c`): a comparison
  has two operands, and one which is itself a comparison is written in
  parentheses. Located at the second operator.
* ``Cannot chain `instanceof`.`` -- A second
  [`instanceof`](./operators.md#the-instance-test-operator-instanceof) after
  the two operands of a first (`x instanceof C instanceof D`): one whose
  left operand is itself a test is written with it in parentheses. Located
  at the second `instanceof`.
* ``Cannot assign to `const <name>`.``, ``Cannot assign to parameter
  `<name>`.``, ``Cannot assign to function `<name>`.``, ``Cannot assign to
  import `<name>`.``, and ``Cannot assign to undeclared variable
  `<name>`.`` -- An
  [assignment](./declarations.md#let-declarations-and-assignments) to a name
  which
  is no `let`'s variable where the assignment is: a `const`, a parameter, a
  function's name, an [import](./imports.md#imports)'s name, or a name which
  no `let` visible there declares (one never declared, one a later `let`
  declares, and one the environment binds, such as `stdout`). Located at the
  name.
* `Cannot assign to an expression; only to a variable.` -- An `=`, or a
  compound assignment operator such as `+=`, after an expression
  statement's whole expression when that expression is no variable's name
  alone (`x.y = 1`, `(x) += 1`, `1 = 1`, `a + b = 1`): only a variable is
  assigned. Located at the operator.
* ``Cannot assign with `?` to `<name>`: it is declared without `?`, so it
  may not hold `void`.`` -- An optional assignment, <code><i>name</i> =
  ?<i>operand</i></code>, to a variable declared <code>let <i>name</i></code>
  rather than <code>let ?<i>name</i></code>. Located at the `?`.
* ``Cannot declare `<name>` twice.`` -- A
  [`const` declaration](./declarations.md#const-declarations), a
  [`let` declaration](./declarations.md#let-declarations-and-assignments), a
  [function statement](./functions.md#function-statements), or an
  [import](./imports.md#imports)'s name (a namespace import's included), of a
  name which an earlier statement of the same list or block declares (by
  any of them, the imports of a command-line program's
  [prelude](../runtime/imports.md#the-command-line-prelude) included), in a
  run of function statements or not, or which the same import binds
  already. Located at the second declaration's name.
* ``Cannot declare `<word>`: it is a reserved word.`` -- A declaration
  (of a variable, a parameter, a function, or a class) whose name is a
  [reserved word](./grammar.md#reserved-words). Located at the word.
* ``Cannot declare `<name>` without a value: only `let ?<name>` may omit
  it.`` -- A `let` declaration with no `=` and expression, of a name not
  marked with `?`. Located at the name.
* ``Cannot declare the keyword parameter `<keyword>` twice.`` -- A
  [function](./functions.md#functions) with two keyword parameters of the same
  keyword. Located at the second one.
* ``Cannot give the keyword argument `<keyword>` twice.`` -- A call with two
  [keyword arguments](./functions.md#keyword-arguments) of the same keyword.
  Located at the second one.
* ``Cannot put a positional argument after a keyword argument.`` -- A call
  with a positional argument (an expression, a spread, or an optional
  argument) after one of its [keyword
  arguments](./functions.md#keyword-arguments), which come after all the
  positional ones. Located at the positional argument.
* ``Cannot put the positional parameter `<name>` after a keyword
  parameter.`` -- A [function](./functions.md#functions)'s positional
  parameter after one of its keyword parameters, which come after all the
  positional ones. Located at the positional parameter's name.
* ``Cannot put the required parameter `<name>` after an optional one.`` --
  A [function](./functions.md#functions)'s required parameter after one of its
  optional parameters: the optional ones come after all the required ones.
  Located at the required parameter's name.
* ``Cannot use a `=>` statement except as the last of a block.`` -- A
  [block](./blocks.md#blocks)'s `=>` statement, its result, followed by
  anything but an optional `;` and the block's `}` (or the end of the text,
  for a block without braces). Located at what follows.
* ``Cannot use a `=>` statement outside a block.`` -- A `=>` statement in a
  top-level program, which has no result. Located at the `=>`.
* ``Cannot use a `=>` statement in an `if` whose value is not used.``;
  ``Cannot use a `=>` statement in a block whose value is not used.``;
  ``Cannot use a `=>` statement in `block <name>`, whose value is not
  used.``; ``Cannot use a `=>` statement in the block of a `while`, whose
  value is never used.``; ``Cannot use a `=>` statement in a `try` whose
  value is not used.``; ``Cannot use a `=>` statement in the `finally` of a
  `try`, whose value is never used.`` -- A `=>` statement which gives the
  value of an expression whose value is not used (see
  [blocks](./blocks.md#blocks)): an `if`, a `try`, a block, or a named
  `block` which is a statement (or inside one, as an `if`'s blocks and a
  `try`'s body and handler are), the block of a `while`, or a `try`'s
  `finally`. Where the expression is the last statement of a function's
  body, which has no `=>` of its own, the message ends ``; to give the
  function's result, use `return`.`` in place of its `.`. Located at the
  value after the `=>`.
* ``Cannot `break` with a value out of a `while` whose value is not
  used.``; ``Cannot `break <name>` with a value out of `block <name>`,
  whose value is not used.`` -- A `break` with a value whose `while` or
  named `block` is a statement, whose value is not used. Located at the
  `break`.
* ``Cannot use namespace `<name>` as a value; name one of its bindings,
  `<name>.<name>`.`` -- The name of a
  [namespace import](./imports.md#imports) anywhere but before a `.` and the
  name of one of its source's bindings: alone, as a keyword argument's
  shorthand, or assigned to. Located at the name.
* ``Cannot use `import` except at the top of a program, before its other
  statements.`` -- An [import](./imports.md#imports) after another statement
  of a program, inside a block or a function, or in text which is not a
  program (a lone expression). Located at the `import`.
* ``Cannot use `else` except after the `}` of an `if`, on the same line.``
  -- The word `else` anywhere but directly after the `}` of an
  [`if`](./blocks.md#if)'s block on the same line: in particular, one which
  begins a line after that `}`, since the line break ended the `if` (and
  its statement) there. Located at the `else`.
* ``Cannot use an `if` as an operand without parentheses.`` -- An
  [`if`](./blocks.md#if) with an access or a binary operator after it, or as
  the operand of an operator (`if (c) { => 1 }.type`,
  `1 == if (c) { => 1 }`, `!if (c) { => true }`): an `if` ends the expression
  it begins, and is an operand only in parentheses,
  `(if (c) { => 1 }).type`. Located at what follows the `if`, or, for an
  operator before it, at the `if`.
* ``Cannot use a `block` as an operand without parentheses.`` -- The same,
  for a [`block`](./blocks.md#named-blocks-and-break), which likewise ends
  the expression it begins.
* ``Cannot use a `while` as an operand without parentheses.`` -- The same,
  for a [`while`](./blocks.md#while), and, with `break`, `continue`, or
  `return` in place of `while`, for those (a named `break` included).
* ``Cannot use `<word>` outside a loop.`` -- A `break` (not a named one) or
  `continue` (_word_) with no [`while`](./blocks.md#while) around it, in
  its condition or block. Located at the word. When the `break`'s value is
  just the name of a [`block`](./blocks.md#named-blocks-and-break) around
  it (parentheses around the name aside), the message instead ends ``; to
  break the block `<name>`, write `break <name> => <value>` or `break <name>
  => void`.`` Found once the whole text is parsed, so a syntax error later
  in the text is reported first.
* ``Cannot use `<word>` here: no loop encloses it in this function.`` -- A
  `break` (not a named one) or `continue` (_word_) in a function with no
  [`while`](./blocks.md#while) around it within the function, though one
  encloses the function: an unnamed `break`'s or `continue`'s scope stops at
  a function's boundary. Located at the word. (A named `break` reaches out
  of a function.) Found once the whole text is parsed, as the one above
  is.
* ``Cannot use `<word>` except after the `}` of a `try`'s block, on the
  same line.`` -- The word `catch` or `finally` (_word_) anywhere but
  after a [`try`](./try-and-throw.md#errors-as-values-try-and-throw)'s block
  (and,
  for `finally`, its `catch`'s block, if any), on the same line as its `}`.
  Located at the word.
* ``A `try` must be followed by a `catch`, a `finally`, or both.`` -- A
  `try` whose block has neither after it. Located at the `try`.
* ``Cannot use a `try` as an operand without parentheses.``; ``Cannot use a
  `throw` as an operand without parentheses.`` -- As for an `if`, above.
* ``A `throw` must be followed by what it throws.`` -- A `throw` followed by
  what ends it, or by `void`. Located at the `throw`.
* ``A `new` must be followed by a class, as a name or in parentheses, and
  its arguments: `new <class>(<args>)`.`` -- A
  [`new`](./expressions.md#construction-new) followed by neither a name (a
  variable's, or a namespace's binding, `ns.name`) nor a parenthesized
  expression. Located at the `new`.
* ``A `new`'s class must be a name or be in parentheses: write `new
  (<class>)(<args>)`.`` -- A `new` whose class goes on with a getter call, a
  method call, or a bracket form before its arguments (`new a.b(1)`).
  Located at the `new`.
* ``A `new` must give its class's arguments in parentheses, even none:
  `new <class>(<args>)`.`` -- A `new` whose class has no argument list after
  it (`new Error`). Located at the `new`.
* ``A braced `throw` must begin with its problem.`` -- A braced
  [`throw`](./try-and-throw.md#errors-as-values-try-and-throw), `throw { ... }`,
  which is empty, or whose first item is a keyword argument, a spread, or a
  `?`-marked value. Located at the `throw`.
* ``A braced `throw` holds one problem, then any keyword arguments.`` -- A
  braced `throw` with a second item which is not a keyword argument.
  Located at the `throw`.
* ``Cannot use `<key>` in a `throw`: it takes the keyword arguments `cause`
  and `stack`, each at most once.`` -- A braced `throw`'s keyword argument
  other than `cause` and `stack`, or a keyword spread (_key_ `...:`).
  Located at the keyword. (One given twice is the general ``Cannot give the
  keyword argument `<key>` twice.``)
* ``Cannot use `return` outside a function.`` -- A `return` with no
  [function](./functions.md#functions) around it, in its body. Located at the
  word.
* ``Cannot give a value to `continue`.`` -- A `continue` followed by
  anything but what ends it (see [`while`](./blocks.md#while)). Located at
  what follows the word.
* ``Cannot use a `=>` after `<form>`: write `<form> <value>`.`` -- A
  `break` or a `return` (_form_) followed directly by `=>`: its value
  follows it directly (a named `break`'s `=>` follows its name). Located at
  the `=>`.
* ``Cannot use `<op>` in an expression.`` -- An `=`, or a compound
  assignment operator such as `+=` (_op_), inside an expression: an
  [assignment](./declarations.md#let-declarations-and-assignments) is a
  statement,
  not an expression (`if (x = 1)`, `f(x += 1)`, `a = b = c`,
  `const c = x = 1`, `return x = 1`, `fn () => x = 1`). Located at the
  operator.
* ``Cannot use `const` except to begin a statement.`` -- The word `const`
  anywhere an expression is read: inside an expression, where a declaration
  cannot be; as a variable, which it cannot name; and where one expression
  alone is wanted, as from the library's `FlanParser.parseExpression()`.
  Likewise ``Cannot use `let` except to begin a statement.`` for the word
  `let`. Located at the word.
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
* `Hole count must be a positive integer.` -- The _N_ of <code>void &#42;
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
#### Classes

The rules of [classes](./classes.md) which a class's text breaks. The
first nine are found as the class is read; the rest are found of the whole
parsed class, after the [results which go nowhere](#syntax-error-catalog)
are, and are what the [AST reader](#flan-ast-errors) reports of a class
given as data too.

* ``Cannot use `this` except in a class's methods, helper functions, and
  static members.`` -- `this` anywhere else, an instance variable's
  initializer included (in the constructor, it is ``Cannot use `this` in a
  constructor.``). Located at the word.
* ``Cannot use `class` except to begin a class statement or
  `class.<name>`.``, ``Cannot use `final` except to begin a class
  statement.``, ``Cannot use `public` except to begin a method in a class's
  body.``, and ``Cannot use `static` except to begin a static member in a
  class's body.`` -- the word where an expression is read. Located at the
  word.
* ``Cannot use `class.<name>` outside a class's body.`` -- a [class-side
  reference](./classes.md#class-side-references) anywhere but in a class's
  body. Located at the word `class`.
* ``Cannot assign to `class.<name>`.`` -- an assignment to a class-side
  reference, which is a getter call. Located at the word `class`.
* ``Cannot use `static` after `<word>`: it comes first, as in `static
  <word>`.`` -- `public static`, `const static`, or `fn static`. Located
  at `static`.
* ``Cannot define a class's constructor twice.`` -- a second
  `constructor`. Located at it.
* ``Cannot use `return` in a constructor.`` -- a `return` in the
  constructor's body (not counting the functions inside it). Located at
  the word `constructor`.
* ``Cannot use `return` in a static block.`` -- a `return` in a [static
  block](./classes.md#static-blocks) (not counting the functions inside
  it). Located at the block's `static`.
* ``Cannot declare `<name>` twice.`` (the
  [declaration](./declarations.md) error) -- two instance variables, or an
  instance variable and a helper function, or two helper functions, of one
  name; or a class's name declared twice in its scope. Located at the
  second.
* ``Cannot assign to parameter `<name>`.`` -- an assignment in the
  constructor to a parameter which is an instance variable (which the
  argument has assigned).
* ``Cannot define method `<name>` twice.``, ``Cannot name method `<name>`
  like an instance variable.``, ``Cannot define method `<name>`: every
  object has a method of that name.``, and ``Cannot name helper function
  `<name>` like an instance variable.`` -- a method's or a helper
  function's name. Located at the method or function. A name which is not
  an identifier is written as the string literal that names it
  (``Cannot define method `"get class"`: …``).
* ``Cannot define getter `<name>` with parameters: a getter call passes
  none.``, ``Cannot define method `<name>`: it is a class's own method, not
  an object's.`` (`op new`, `op instanceof from`, `op as from`), ``Cannot
  define method `<name>`: no operator a class may define for its objects
  calls it.``, and ``Cannot define method `<name>` with these parameters:
  its operator passes <count>.`` -- a method named for a getter or an
  operator (see [getters and
  operators](./classes.md#getters-and-operators)) which breaks that kind's
  rules. Located at the method.
* ``Cannot use `<name>` in an instance variable's initializer: the
  constructor has a parameter of that name.`` -- an initializer's use of a
  name which a parameter of the constructor declares and which is not an
  instance variable (the initializer is an assignment at the start of the
  constructor's body, where the name would refer to the parameter).
  Located at the use.
* ``Cannot use instance variable `<name>` in an initializer: only the
  constructor assigns it.`` -- an initializer's use (directly, or in a
  function inside it) of an instance variable which a parameter of the
  constructor assigns. An initializer uses only the instance variables
  whose initializers come before it in the text. A rule of the text alone:
  an AST read as data may have the assignment an initializer becomes use
  such a variable, since the constructor's parameters are bound before its
  body's statements. Located at the use.
* ``Cannot assign to instance variable `<name>` outside the
  constructor.`` -- an assignment of an instance variable in a method or a
  helper function. Located at the assignment.
* ``Instance variable `<name>` has no initializer, and no constructor
  assigns it.`` -- an instance variable without an initializer which no
  parameter or assignment of the constructor assigns, or a class with no
  constructor. Located at the class statement.
* ``Cannot bind instance variable `<name>` to an optional parameter:
  declare it `const ?<name>`.`` -- a constructor's optional parameter
  named like an instance variable which may not hold `void`. Located at
  the constructor.
* ``Cannot declare `<name>` in the constructor: it is an instance
  variable's name.`` -- a declaration in the constructor (a `const`, a
  `let`, or a function statement) of an instance variable's name.
* ``Cannot assign instance variable `<name>` twice.`` -- an assignment in
  the constructor (an initializer included) of an instance variable which
  its parameter, its initializer, or an assignment before it (on some
  path) has assigned. Located at the assignment.
* ``Cannot assign instance variable `<name>` here: a constructor assigns
  one only in a statement of its body, or of a block of an `if` there.``
  -- an assignment of an instance variable in the constructor anywhere
  else: in a loop, a `try`, a named block, an expression, or a function.
  Located at the assignment.
* ``Instance variable `<name>` is not assigned on every path through the
  constructor.`` -- a path through the constructor which reaches its end
  without assigning it. Located at the constructor.
* ``Cannot use `this` in a constructor.``, ``Cannot use helper function
  `<name>` in a constructor.``, and ``Cannot use `super.<name>` in a
  constructor.`` -- a use of the object in the constructor (its
  initializers and the functions inside it included), which no code
  reaches until `new` gives it. Located at the use.
* ``Cannot use instance variable `<name>` before it is assigned.`` -- a
  read in the constructor (a function inside it included) which comes
  before the variable is assigned, on some path. Located at the use.
* ``Cannot define static method `<name>` twice.``, ``Cannot name static
  method `<name>` like a static variable.``, ``Cannot name static method
  `<name>` like a static helper function.``, and ``Cannot define static
  method `<name>`: every class has a method of that name.`` -- a static
  method's name; and the getter and operator errors above as they are for
  a static method named for a getter or an operator (``Cannot define
  static method `<name>`: no operator a class may define for itself calls
  it.``, and the like). Located at the method.
* ``Static variable `<name>` has no initializer, and no static block
  assigns it.`` -- a static variable with no initializer which no static
  block assigns. Located at the class.
* ``Static variable `<name>` is not assigned on every path through the
  static blocks.`` -- one which a static block assigns on some paths
  through the class's static initialization but not all (see [static
  blocks](./classes.md#static-blocks)). Located at the static
  initialization.
* ``Cannot assign static variable `<name>` twice.`` -- a second assignment
  of a static variable on a path, which includes an assignment of one which
  has an initializer. Located at the assignment.
* ``Cannot assign static variable `<name>` here: a static block assigns one
  only in a statement of its body, or of a block of an `if` there.`` -- an
  assignment of a static variable in a static block's loop, `try`, named
  block, expression, or function. Located at the assignment.
* ``Cannot declare `<name>` in a static block: it is a static variable's
  name.`` -- a declaration in a static block (not counting the functions
  inside it) of a static variable's name. Located at the block declaring it.
* ``Cannot use static variable `<name>` before it is assigned.`` -- an
  initializer or a static block reading a static variable, by its name or
  through a reference to the class, before the static initialization
  assigns it. Located at the use.
* ``Cannot use instance variable `<name>` in the class's static code.``,
  ``Cannot use helper function `<name>` in the class's static code.``,
  ``Cannot use static variable `<name>` outside the class's static
  code.``, and ``Cannot use static helper function `<name>` outside the
  class's static code.`` -- one side of a class's code naming a member of
  the other's (see [static members](./classes.md#static-members)). Located
  at the use.
* ``Cannot assign to static variable `<name>` outside a static block.`` --
  an assignment of a static variable in the class's other code. Located at
  the assignment.
* ``Cannot use `class.<name>` in the class's static code.`` -- a
  [class-side reference](./classes.md#class-side-references) in the
  class's static code, which names its members otherwise. Located at the
  use.
* ``Cannot use `<target>.<name>`: class `<class>` has no static method,
  static variable, or static helper function `<name>`.`` -- a class-side
  reference, or a getter call or method call on the class's name inside
  its body, which reaches no method of the class object and no static
  variable or static helper function (see [class-side
  references](./classes.md#class-side-references)); _target_ is `class`
  or the class's name. Located at the use.
* ``Cannot use `class` except to begin a class statement or
  `class.<name>`.`` -- the AST reader's too, for a `VarRef` of `class`
  which is not the `target` of a `Call` or an `Apply`. Located at the
  reference.

## Flan AST errors

A program may be given not as text but as its [AST](./ast.md), a value
(see [ASTs from data](./ast.md#asts-from-data)), as `flan` takes a file of
FVAL1 text which begins `fval1:`. Before it runs, the value is checked
against the [Flan AST types](./ast.md#types), node by node, depth first, each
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
value's description (``a value of type `<type>` ``, or `` `true` `` or
`` `false` `` for a `boolean`), and _name_ and _key_ a name and a
keyword:

* <code>Expected a Flan AST node; got <i>what</i>.</code> -- a value which is
  not a `pickle`; or ``... got a pickle tagged `<tag>`.`` for a pickle
  whose tag is not in the `core.flan.ast` namespace.
* ``Unknown Flan AST type `<tag>`.`` -- a pickle of a tag in the
  namespace which names no type, or another version of one.
* ``Expected an expression; got a `<type>`.`` -- a `VarDef`, a `VarSet`,
  an `Import`, or a `Program` where an expression must be (a `Program`
  stands only at the root); also ``Expected an expression or a `VarSet`;
  ...`` for a block's statement, ``Expected a `VarDef`; ...`` for one of its
  `vars`, and ``Expected an `Import`; ...`` for one of a program's
  `imports`.
* ``Expected a `Program`; got a `<type>`.`` -- a root which is not a
  `Program`, where a program to run must be one (a bare `Block`, say).
* ``Expected a `Function` with a `name`; got one without.`` -- one of a
  block's `funcs` with no `name`.
* ``Expected the payload of a `<type>` to be a `record`; got <what>.`` (or
  `` `null` `` for an `Intrinsics`).
* ``Missing field `<field>` of a `<type>`.`` -- a required field absent;
  also ``... of a `parameter`.`` for a function's parameter record, and its
  `key` for a keyword parameter.
* ``Unexpected field `<field>` in a `<type>`.`` (or ``in a span.``) -- a
  field the type does not have.
* <code>Expected <i>form</i>; got <i>what</i>.</code> -- a field whose value is
  not of its form, located at the field: `` a `symbol` ``; `` `true` (or no such
  field) `` for a flag such as `opt`; an `array` of the nodes it holds;
  `an element (no hole); got a hole.` for a hole in one; a non-empty array
  for a block's `imports`, `vars`, or `funcs`, which are absent when empty;
  a parameter record, and one of the kinds of parameter for its `kind`; a
  `string` source, <code><i>scheme</i>:<i>path</i></code>, for an `Import`'s
  `source`, and a non-empty array of binding records `{ key, name }` for its
  `bindings` (which a namespace import, one with a `symbol` `namespace`, may
  leave out); a span record,
  a `string` for its `path`, and a non-negative `int` for its `start` and
  `length`.
* ``Cannot declare `<name>` twice.`` -- two of a block's `imports`' names
  (a namespace import's name among them), `vars`, and `funcs` with one
  name, two of an `Import`'s `bindings` with one `name`, or two of a
  function's parameters; located at the second.
* ``Cannot use namespace `<name>` as a value; name one of its bindings,
  `<name>.<name>`.`` -- a reference, in a `Program`'s `body`, to the name of
  one of its namespace imports, which nothing binds; located at the body.
* ``Cannot use `class.<name>` outside a class's body.`` -- a class-side
  reference (a `VarRef` of `class`) in a `Program`'s `body` but not in a
  class's code; located at the body.
* ``Cannot declare the keyword parameter `<key>` twice.`` -- two keyword
  parameters of one keyword.
* ``Cannot put a parameter of kind `@<kind>` after one of kind `@<kind>`.``
  -- a function's parameters out of their order (`required`, `opt`, at most
  one `rest`, the keyword ones, at most one `keywordRest`).
* <code>Expected keyword pairs (an even number of elements); got
  <i>count</i>.</code> -- a `Call`'s `keywords` of an odd count of elements, or
  none.
* ``Cannot give the keyword argument `<key>` twice.`` -- a `Call`'s
  `keywords` with one keyword twice; located at the second.
* <code>Expected at least two operands; got <i>count</i>.</code> -- a
  `VoidWrangler` with fewer than two.
* ``A `Literal` cannot hold a value of type `<type>`.`` -- a literal whose
  value is, or holds at any depth, an `object` or an `iota`, which have
  identity and so are never data written as itself; located at that value.
* A stated result which goes nowhere (see
  [ASTs from data](./ast.md#asts-from-data)), with the message the syntax
  error for the same program's text has (``Cannot use a `=>` statement in
  an `if` whose value is not used.`` and the rest, above); located at the
  `Block`'s `result`, or at the `Call` or `Apply` of `break`.
* A rule of a `Class` broken (see [classes](#classes)), with the message
  the syntax error for the same class's text has; located at the node the
  syntax error is located at (a `VarSet`, a `VarRef`, a member's
  `Function`, the `Class` itself), or the nearest one with a path.
* ``Cannot declare `<name>` twice.`` -- also two of a `Class`'s instance
  variables and helper functions of one name.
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
  * `` `<key>` must be a string. ``
  * `` `<key>` must be a `Bytes@1` value. `` -- a `KeyPair@1` key.
  * `` `<key>` must be non-empty. `` -- a `KeyPair@1` algorithm.
  * `` `tag` is outside the tag syntax. `` -- a `Hash@1` algorithm tag, such
    as `""` or `a.b`.
  * `Invalid base64url length.`, `Invalid base64url padding.`,
    `` Invalid base64url character: `<char>`. ``, and
    `Non-canonical base64url: leftover bits are not zero.`
  * `an integer needs at least one byte.` and `integer bytes are not minimal.`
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
[span](./ast.md#spans) of the program's AST and not the source, the location is
<code><i>path</i>@<i>start</i>+<i>length</i></code>: the span's start, as a
count of code points from the start of the source, and its length in code points
(`+1` for a part of one character), with the path the span gives or
[inherits](./ast.md#spans). As much of that as the span has is given: with no
path to give, nor any inherited, the location begins `@`; with no length (or a
length of `0`), it is the start alone
(<code><i>path</i>:<i>line</i>:<i>column</i></code>, or
<code><i>path</i>@<i>start</i></code>); with no start, it is _path_. With no
span at all (an AST built without them), the message is _message_ alone.

The location is the extent of the innermost part of the program being
evaluated when the error arose, among those with a span (see
[Flan AST types](./ast.md#spans)): the call that failed, a getter call,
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
the wrong type is located there, since the literal desugars to method
calls; see [arrays](./ast.md#arrays) and [records](./ast.md#records)); a variable with no binding; or the expression of a `const` declaration
which produces `void`. The parts of an
[array literal](./ast.md#arrays) are arguments of the calls it desugars to,
so an element, a spread's operand, or a hole count which an array rejects is
located at itself. A part of a
program with no span of its own is located by the nearest part around it
which has one. So `[it[5]]`, `it.hash(it[5])`, `iota().name ?? it[5]`, and
`const x = it[5]` against `[1]` each report `Index 5 out of range (length 1).`
located at `it[5]`: `program:1:2-6`, `program:1:9-13`, `program:1:16-20`, and
`program:1:11-15`.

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
  which is a reserved word. For a name which an [import
  source](../runtime/imports.md) binds, or which was once bound in every
  program's global environment, the message adds, before its period, how to
  import it: ``; import it with `import { <name> } from <source>` `` (`cap:` for
  `stdout`, `iota`, `args`, and the vat's other capabilities and run
  inputs, and `core:intrinsics` for `intrinsics`); for `core`, ``; import
  what is used from a `core:` source, such as `import { json } from
  core:dataFormats` ``; and for `globals`, ``; import `args`, `argv`, or
  `env` from `cap:` ``.
  Its problem is `core.problem.UnboundVariable@1 { reference }`, `reference` a
  string. A program can catch it where it arises as the program runs (from an
  AST made otherwise than by parsing); one found before the program runs is
  not catchable by the program.

Three runtime errors are found when a program is prepared, before any of it
is evaluated: an [import](./imports.md#imports) of what is not there. Each is
located at the import (or at the reference, for a namespace import's
binding), and `fvi` and `flan` report them as they report an unbound
variable, before reading any input:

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

An AST made otherwise than by parsing (see [Flan AST types](./ast.md)) may
hold an assignment the parser would reject, which fails when it is
evaluated:

* ``Cannot assign to `<reference>`: it is not a `let` variable.`` -- A
  [`VarSet`](./ast.md#varset) whose name is bound to a value (or to `void`)
  rather than to a [`let`](./declarations.md#let-declarations-and-assignments)'s
  variable, or not bound at all. _reference_ is as for an unbound
  variable. An optional `VarSet` whose expression produces `void`, assigned
  to a variable not declared optional, is
  ``Cannot use an expression which produces `void` as the value of a
  variable not declared with `?`.``
  Its problem is `core.problem.NotAVariable@1 { reference }`, `reference` a
  string.

### Runtime error catalog

* ``Cannot get `.<name>` of a value of type `<type>`.`` -- A getter call on a
  value whose type has no getter of that _name_: the method <code>get
  <i>name</i></code> is not one of its methods, reported in words for a getter
  call. (There is no separate notion of a name being "not a getter at all": a
  getter exists only as a type's method, so `.bogus` and `.length` on an `int`
  are the same error. The same method call written <code>."get
  <i>name</i>"()</code> reports the method entry below instead.) In this and the
  method entries, _name_ is written as an identifier when it is one and as a
  string literal otherwise: `."op []"`.
  Its problem is `core.problem.TypeLacksGetter@1 { name, type }`.
* ``Cannot index a value of type `<type>`.`` -- A bracket form on a value
  whose type does not take one: the method `op []` is not one of its methods,
  reported in words for the bracket form. (The same method call written
  `."op []"(key)` reports the method entry below instead.)
  Its problem is `core.problem.NotIndexable@1 { type }`.
* ``Index must be an `int`; got a value of type `<keyType>`.`` -- A
  bracket form on an array, string, or `blob` whose key is not an `int`.
  Its problem is `core.problem.IndexNotInt@1 { type }`.
* ``Cannot slice a value of type `<type>`.`` -- A
  [slice
  form](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls),
  or a call of the method `op [..]` or `op [..!]`, on a value whose type has
  no such method (one which is not an array, a string, or a `blob`).
  Its problem is `core.problem.NotSliceable@1 { type }`.
* ``Slice start must be an `int`; got a value of type `<type>`.``,
  ``Slice end must be an `int`; got a value of type `<type>`.`` -- A slice
  of an array, string, or `blob` whose start or end is not an `int`.
  Located at that bound.
  Its problem is `core.problem.SliceBoundNotInt@1 { bound, type }`, `bound`
  `@start` or `@end`.
* ``Slice start must not be negative; got `<start>`.`` -- A slice whose
  start is less than `0`. Located at the start.
  Its problem is `core.problem.SliceStartNegative@1 { start }`.
* ``Slice end must not be less than its start (`<start>`); got `<end>`.``
  -- A slice whose end is less than its start, with either separator (so
  an inclusive slice is never empty, and an exclusive one is empty where
  the two are equal). Located at the end.
  Its problem is `core.problem.SliceEndBeforeStart@1 { start, end }`.
* <code>Index <i>index</i> out of range (length <i>length</i>).</code> -- An
  `int` index on an array, string, or `blob` which is negative or not less than
  the length. _index_ and _length_ are plain decimal. This is the system problem
  `core.problem.IndexOutOfRange@1 { index, length }`, which a program can
  [catch](./try-and-throw.md#errors-as-values-try-and-throw). (A bracket form in
  a
  position
  which [accepts `void`](./evaluation.md#producing-void) produces `void` for it
  instead, as it does for the two errors after the next.)
* <code>Cannot get index <i>index</i>: it is a hole.</code> -- An in-range array
  index at which the array has a hole.
  Its problem is `core.problem.IndexIsHole@1 { index }`.
* ``Record key must be a `symbol` or `string`; got a value of type
  `<keyType>`.`` -- A bracket form on a record whose key is neither a symbol
  nor a string. (A record's keys are symbols; a string names the key of the
  same name.)
  Its problem is `core.problem.RecordKeyWrongType@1 { type }`.
* ``No such key: `<key>`.`` -- A key not present in the record. _key_ is the
  key's name.
  Its problem is `core.problem.NoSuchKey@1 { key }`.
* ``Cannot call `.<name>()` on a value of type `<type>`.`` -- A method call
  whose _name_ is not a method the value's type has. (A method exists only
  as a type's method, under its whole name: a method call with the name from
  a getter call, such as `.length()`, is this error, since the type's method is
  `get length`.)
  Its problem is `core.problem.TypeLacksMethod@1 { name, type }`.
* ``Cannot call a value of type `<type>`.`` -- A call of a value whose
  type cannot be called: the method `op ()` is not one of its methods,
  reported in words for a call. (The same method call written
  `."op ()"(...)` reports the method entry above instead.)
  Its problem is `core.problem.NotCallable@1 { type }`.
* ``Cannot use `<operator>` with <value>: it is not a class.`` -- A
  [`new`](./expressions.md#construction-new) of a value which is not a
  [class](../runtime/class.md), so has no method `op new`, or an
  [`instanceof`](./operators.md#the-instance-test-operator-instanceof) whose
  right-hand side is not one (located there): _operator_ is `new` or
  `instanceof`, and _value_ is ``a value of type `<type>` `` or, for an
  object, ``an object of class `<class>` ``. (The same method call written
  `."op new"(...)` reports this too.) Its problem is
  `core.problem.NotAClass@1 { type, class?, operator }`, `operator` a
  symbol (`@new`, `@instanceof`, or `@extends`).
* ``Cannot make an instance of class `<class>` with `new`.`` -- A `new` of a
  class which makes no instances that way (see
  [construction](../runtime/class.md#construction)): an abstract class
  (`Base`, `Value`, `Object`), a data type's class, a class of objects
  only the system makes, or a metaclass. Its problem is
  `core.problem.NotConstructable@1 { class }`. A class which does make
  instances checks its arguments as any method does: `new Error(...)`'s are
  the method `op new`'s, reported as ``Argument 1 of `."op new"()` ...``,
  ``Method `."op new"()` takes 1 argument; got 0.``, and the keyword
  arguments' errors.
* ``Cannot use static variable `<name>` of class `<class>` before it is
  initialized.`` -- A reference to a [static
  variable](./classes.md#static-variables) before it is assigned, from code
  which the class's static initialization called (located at the
  reference). Its problem is
  `core.problem.StaticVariableNotInitialized@1 { class, name }`, both
  symbols.
* ``Cannot extend class `<class>`: it is final.`` -- A class statement's
  `extends` which gives a class no class may extend (see
  [subclasses](./classes.md#subclasses)): one declared `final`, a built-in
  class but `Object`, or a metaclass. Its problem is
  `core.problem.NotExtendable@1 { class }`. An `extends` which gives no class
  is the `NotAClass` error above, `operator` `@extends`.
* ``Cannot use `<name>` before its definition is evaluated.`` -- A class
  statement's `extends` which uses the name of a function or class
  statement of its run which comes at or after it. Its problem is
  `core.problem.DefinitionNotEvaluated@1 { name }`.
* ``Cannot call `super.<name>()`: class `<class>` has no such method.`` --
  A call on `super` of a method the superclass has none of (a getter call
  written ``super.<name>``). Its problem is
  `core.problem.SuperLacksMethod@1 { class, name }`, `name` the method's
  (`get <name>` for a getter).
* When the receiver is an [`object`](../runtime/object.md), a method it
  lacks is reported of the object, by its name, and not of its type, since
  which methods an object has is a matter of the object:
  `` Cannot get `.<name>` of `<object>`: it has no such getter. ``,
  `` Cannot call `.<name>()` on `<object>`: it has no such method. ``,
  `` Cannot index `<object>`: it has no method `op []`. ``, and
  `` Cannot call `<object>`: it has no method `op ()`. `` (a call of an
  object which is not a function). An object with no name is not named:
  `` Cannot call an object which has no method `op ()`. ``, and likewise
  for the others.
  Their problem is `core.problem.ObjectLacksMethod@1 { form, object?, name?
  }`: `form` is `@getter`, `@method`, `@bracket`, `@call`, or `@slice`;
  `object` is the object's name, absent for an object with none; and `name` is
  the getter's or method's, absent for a bracket form and a call.
* `` Cannot use an expression which produces `void` as <use>. `` -- An
  expression which [produces `void`](./evaluation.md#producing-void) where a
  value
  is required. _use_ says what the value was for: `the receiver of a getter
  call` (or of `a method call`, `a bracket form`, `a call`); `a method
  argument`, `a call argument`, `a bracket key`, `a keyword argument` (a
  plain one, `k: e`); `the arguments of a call` (or of `a method call`, and
  so on: those of a call with an argument spread); ``the value of a
  `const` ``, ``the value of a `let` ``, and `the value of an assignment`;
  `an if test`; and, from the library's `evaluate()`, `a result`. (The
  operands of a comparison operator, a pickle's tag and payload, an array literal's elements, spreads'
  operands, and hole counts, and a record literal's computed keys and
  values and spreads' operands are method arguments: see
  [`intrinsics`](../runtime/intrinsics.md), [arrays](./ast.md#arrays), and
  [records](./ast.md#records).)
  Its problem is `core.problem.VoidUsed@1 { use }`, `use` a string.
* ``Function `<name>` takes <expected> argument(s); got <actual>.`` -- A
  call of a [function](../runtime/function.md) with the wrong number of
  arguments. _name_ is the function's name, and the rest is as in the next
  entry: `` Function `iota` takes 0 arguments; got 1. `` For a
  function with no name (one a function expression made without one), it is
  `Function takes ...`, with no name. For a function with a rest parameter,
  called with fewer arguments than its required ones, it is ``Function
  `<name>` takes at least <least> argument(s); got <actual>.`` For one with
  optional parameters and no rest parameter, it is ``Function `<name>` takes
  <least> or <most> arguments; got <actual>.`` when it has one optional
  parameter, and <code>... takes <i>least</i> through <i>most</i> arguments
  ...</code> when it has more, as ``
  Function `f` takes 1 through 3 arguments; got 4. `` Its problem is
  `core.problem.ArgCount@1 { callee, name?, min, max?, actual }`, `callee`
  `@function`, `name` absent for a function with none, `min` and `max` the same
  for an exact count, and `max` absent for "at least".
* ``Function `<name>` takes no keyword argument `<keyword>`.`` -- A call of a
  [function](../runtime/function.md) with a [keyword
  argument](./functions.md#keyword-arguments) it has no keyword parameter for,
  and no keyword rest parameter (`Function takes ...` for a function with
  no name). Located at the call.
  Its problem is `core.problem.KeywordUnknown@1 { callee, name?, key }`,
  `callee` `@function`.
* ``Function `<name>` requires the keyword argument `<keyword>`.`` -- A call
  of a function without the keyword argument one of its required keyword
  parameters takes (`Function requires ...` for a function with no name).
  Located at the call.
  Its problem is `core.problem.KeywordMissing@1 { callee, name?, key }`,
  `callee` `@function`.
* ``Method `.<name>()` takes no keyword argument `<keyword>`.`` -- A method
  call with a keyword argument the method does not take, as
  `` Method `.concat()` takes no keyword argument `k`. `` Located at the
  call.
  Its problem is `core.problem.KeywordUnknown@1 { callee, name?, key }`,
  `callee` `@method`.
* ``Method `.<name>()` takes <expected> argument(s); got <actual>.`` -- A
  method call with the wrong number of arguments. The word is `argument`
  when _expected_ is 1 and `arguments` otherwise; both counts are plain
  decimal. A getter takes none, so `."get length"(1)` is
  `` Method `."get length"()` takes 0 arguments; got 1. `` A method with an
  optional argument says <code>takes <i>least</i> or <i>most</i>
  arguments</code>, as `` Method `.break()` takes 0 or 1 arguments; got 2. ``
  Its problem is `core.problem.ArgCount@1 { callee, name?, min, max?,
  actual }`, `callee` `@method`, as for a function.
* ``Method `.<name>()` takes an even number of arguments; got <actual>.``
  -- A call of a method which takes its arguments in pairs, the intrinsics
  object's `.record()`, with an odd number of them: `intrinsics.record(@a)`
  is `` Method `.record()` takes an even number of arguments; got 1. ``
  A method which also takes one argument alone, a record's or an array's
  `.with()`, says `takes one argument or an even number of them`,
  as `` Method `.with()` takes one argument or an even number of them; got
  3. ``
  Its problem is `core.problem.ArgsUnpaired@1 { callee, name, actual, single
  }`, `single` whether the method also takes one argument alone.
* ``Argument <index> of `.<name>()` must be a value of type `<expected>`; got
  `<actual>`.`` -- A method argument of the wrong type. _index_ is the
  argument's position, counting from 1. `.hash()` expects a `symbol`, so
  `.hash("fid1")` is `` Argument 1 of `.hash()` must be a value of
  type `symbol`; got `string`. `` Where an argument may be of more than one
  type, _expected_ lists them, joined by `or`: a record key given to
  `.with()` is ``must be a value of type `symbol` or `string` ``.
  Its problem is `core.problem.ArgWrongType@1 { callee, name, index, expected,
  type }`, `expected` an array of the type names.
* ``Argument <index> of `.<name>()` must be an object of class `<class>`; got
  <what>.`` -- A method argument which must be an object of a class, but is
  not: _what_ is `` a value of type `<type>` `` or, for an object of
  another class, `` an object of class `<other>` ``. The function given to
  `.forEach()` is such an argument: `[1].forEach(5)` is
  `` Argument 1 of `.forEach()` must be an object of class `Function`; got
  a value of type `int`. `` (A function which does not take two arguments
  is the function's own count error, `Function takes ...`, at the call of
  `forEach`.)
  Its problem is `core.problem.ArgWrongClass@1 { callee, name, index,
  expectedClass, type, class? }`, `class` absent for a value which is not an
  object.
* ``Argument <index> of `.<name>()` must not be negative; got `<value>`.`` --
  A method argument which is a count, of an `int` less than 0. _value_ is
  the argument in plain decimal: `intrinsics.emptyArray(-1)` is
  `` Argument 1 of `.emptyArray()` must not be negative; got `-1`. ``
  Its problem is `core.problem.ArgNegative@1 { callee, name, index, value }`.
* ``Argument <index> of `.<name>()` must be from <least> to <most>; got
  `<value>`.`` -- A method argument which is an `int` outside the range the
  method takes. _value_ is the argument in plain decimal:
  `exit.break(256)`, whose status is from 0 to 255, is
  `` Argument 1 of `.break()` must be from 0 to 255; got `256`. ``, and so
  is a byte to search a `blob` for: `#0x[01].locate(256)` is
  `` Argument 1 of `.locate()` must be from 0 to 255; got `256`. ``
  Its problem is `core.problem.ArgOutOfRange@1 { callee, name, index, min,
  max, value }`.
* ``Argument <index> of `.<name>()` must be <expected>; got <what>.`` -- A
  method argument of the right type which is not a value the method takes
  in that place. A string's search methods take a one-code-point string as
  an item: `"abc".startsWith("ab")` is `` Argument 1 of `.startsWith()` must
  be a one-code-point `string`; got a `string` of 2 code points. `` (a
  string to look for goes to `.startsWithSeq()` and its kin). A built-in
  function's argument errors are worded the same way, the call written as
  the function's, <code><i>name</i>()</code>: a depth given to `core:tty`'s
  `resolvePalette()` must be one of three symbols, so `resolvePalette({},
  @none)` is `` Argument 2 of `resolvePalette()` must be `@ansi16`,
  `@xterm256`, or `@rgb`; got `@none`. ``
  Its problem is `core.problem.ArgWrongValue@1 { callee, name, index,
  expected, actual }`, `expected` and `actual` strings, the phrases the
  message reads.
* ``Argument <index> of `.<name>()` must be <expected>: <problem>`` -- A
  method argument of the right type which is not well-formed as what the
  method takes, where what is wrong with it is a sentence of its own,
  _problem_. The palettes and colors of [`core:tty`](../runtime/tty.md)
  are such arguments: `modeOf("nope")` is `` Argument 1 of `modeOf()` must
  be a color: Invalid color: `"nope"` is not a standard color name, an
  `xterm<N>` index, or an RGB value (`#` and three or six hex digits). ``,
  and `overlayPalette({}, { bogus: {} })` is `` Argument 2 of
  `overlayPalette()` must be a palette record: Unknown span kind:
  `bogus`. ``
  Its problem is `core.problem.ArgNotWellFormed@1 { callee, name, index,
  expected, why }`, `expected` and `why` strings, `why` the sentence
  _problem_.
* ``Argument <index> of `.<name>()` must not have holes; index <hole> is a
  hole.`` -- An array argument with a hole where the method takes only
  elements, as the run an array's `.locateSeq()` and its kin look for:
  `[1, 2].locateSeq([1, void])` is `` Argument 1 of `.locateSeq()` must
  not have holes; index 1 is a hole. ``
  Its problem is `core.problem.ArgHasHole@1 { callee, name, index, hole }`.
* ``The result of the function given to `.<name>()` must be <expected>; got
  <what>.`` -- A result of the function given to a method, which
  is not what the method needs of it, located at the method's call. _what_ is
  `` `void` ``, the result's type, a string's length, or an out-of-range
  `int` in plain decimal. A string's and a `blob`'s `.map()` need an element
  of their own: `"ab".map(fn (i, c) => 1)` is `` The result of the function
  given to `.map()` must be a one-code-point `string`; got `int`. ``, and
  `#0x[01].map(fn (i, b) => 256)` is `` The result of the function given to
  `.map()` must be an `int` from 0 to 255; got `256`. `` (A record's and an
  array's `.map()` take any result, `void` included.) A `.filter()` needs a
  `boolean`: `[1].filter(fn (i, v) => 1)` is `` The result of the function
  given to `.filter()` must be a `boolean`; got `int`. ``
  Its problem is `core.problem.GivenFunctionResult@1 { method, expected,
  actual }`, `expected` and `actual` strings, the phrases the message reads.
* ``Unknown hash algorithm: `<name>`.`` -- The argument of `.hash()` is a
  symbol whose string names no algorithm Flan defines. _name_ is
  that string, not the symbol's syntax: `.hash(@md5)` reports
  `` Unknown hash algorithm: `md5`. ``
  Its problem is `core.problem.HashAlgorithmUnknown@1 { algorithm }`.
* ``Cannot hash a value of type `<type>` with `<name>`.`` -- `.hash()` on a
  value the algorithm is not defined for, as `sha256` is defined only for
  `blob`, and `fid1` only for data: _type_ is then the type of the
  [identity-bearing object](../runtime/README.md#identity-bearing-objects)
  the walk reached, which may be inside the value hashed.
  Its problem is `core.problem.NotHashable@1 { type, algorithm }`.
* ``<Part> must be a value of type `<expected>`; got `<actual>`.`` -- A part
  of a construct whose result is of the wrong type. An `Apply` built
  otherwise than by parsing whose `args` is not an `array` reports
  _Part_ as `Arguments`, and one whose `keywords` is not a `record` as
  `Keyword arguments`, at that expression. (A spread is not such a part: an
  argument spread, an array or record literal's spread, and a keyword
  spread convert a value of another type with the intrinsics object's
  `infix as` first, so `f(...1)`, `[...1]`, and `{ ...1 }` report the
  conversion's error, ``Cannot convert a value of type `int` to class
  `Array`.`` or ``…to class `Record`.``, at the spread's expression; see
  [spreads and `as`](./operators.md#spreads-and-as). Called directly, `concat`
  and `overlay` convert nothing: `[1].concat(2)` reports
  `` Argument 1 of `.concat()` must be a value of type `array`; got `int`. ``
  at the argument. An array
  or record literal's computed keys and hole counts are arguments of the
  methods the literal desugars to, whose own messages report them:
  `{ (1): 1 }` reports
  `` Argument 1 of `.record()` must be a value of type `symbol` or `string`; got `int`. ``,
  at the argument.) The
  [method `pickle`](../data-model/pickle.md#the-method-pickle)
  reports a tag which is not a `symbol` the same way, as `Pickle tag`, at
  the call: `#(1)(2)` reports
  `` Pickle tag must be a value of type `symbol`; got `int`. ``
  An [`if`](./blocks.md#if)'s test which produces a value other than a
  `boolean` reports `If test`, at the test: `if (1) { => 2 }` reports
  `` If test must be a value of type `boolean`; got `int`. ``
  Its problem is `core.problem.PartWrongType@1 { part, expected, type }`,
  `part` a string (`arguments`, say) and `expected` an array of the type
  names.
* ``Cannot <verb> values of different types: `<type>`, `<type>`.`` -- An
  [arithmetic operator](./operators.md#arithmetic-operators) (`+`, `-`, `*`,
  `/`, `%`, or `**`, which call the intrinsics object's methods of those
  names with `infix ` before them, and so the first operand's method `op +`,
  `op -`, `op *`, `op /`, `op %`, or `op **`) of two values of different
  types, the first operand's type named first: _verb_ is `add`,
  `subtract`, `multiply`, `divide`, `take the remainder of`, or
  `exponentiate`. A
  [bitwise operator](./operators.md#bitwise-operators) (`<<`, `>>`, `&`, `^`,
  or `|`) reports the same way, _verb_ being `shift` (for `<<` and `>>`),
  `bitwise-and`, `bitwise-xor`, or `bitwise-or`.
  So `1 + 1.5` reports ``Cannot add values of different types: `int`,
  `float`.`` A first operand whose type has no such method reports the
  error of a method call of a method its type does not have: `"a" + 1`
  reports ``Cannot call `."op +"()` on a value of type `string`.``
  Its problem is `core.problem.OperandTypesDiffer@1 { verb, first,
  second }`, `verb` a string (`take the remainder of`, say) and `first`
  and `second` the two type names.
* `Division by zero.` -- The arithmetic operator `/` or `%`, or the method
  `op /` or `op %`, of an `int` with a divisor of zero: `1 / 0`.
  Its problem is `core.problem.DivisionByZero@1 {}`, with no fields.
* ``Exponent must not be negative; got `<exponent>`.`` -- The arithmetic
  operator `**`, or the method `op **`, of an `int` with a negative
  exponent, whose power an `int` cannot hold: `2 ** -1`.
  Its problem is `core.problem.NegativeExponent@1 { exponent }`.
* ``` `int` too large: more than <max> bits. ``` -- An arithmetic operator,
  or its method, whose result's magnitude has more bits than an `int` can
  here (see [limits](../limits.md)), as a literal too large is a syntax
  error with the same text. Its problem is `core.problem.IntTooLarge@1 {
  max }`, and it ends the run (see [errors past the
  limits](#errors-past-the-limits)).
* <code>Cannot convert <i>value</i> to <i>target</i>.</code> -- The
  [coercion operator](./operators.md#the-coercion-operator-as) `as` (or the
  intrinsics object's method `infix as`), when neither the value's method
  `op as` nor the target class's method `op as from` converts the value;
  and a spread of a value which does not convert to an `array` (or, for a
  record or keyword spread, a `record`), located at the spread's
  expression (see [spreads and `as`](./operators.md#spreads-and-as)).
  _value_ is ``a value of type `<type>` `` or ``an object of class
  `<class>` ``, and _target_ is ``class `<class>` ``:
  ``Cannot convert a value of type `string` to class `Int`.``
  Its problem is `core.problem.NotConvertible@1 { type, class?, toClass }`:
  the value's type name, and its class's name if it is an object; and
  `toClass`, the target class's name.
* ``Cannot convert a `float` to `int`: it is not integral.``,
  ``…: it is not finite.``, and ``Cannot convert an `int` to `float`: it is
  too large to be exact.`` -- A coercion between `int` and `float` which is
  not exact: a `float` which is not integral, or is `nan` or an infinity, to
  `int`; or an `int` which a `float` does not hold exactly, to `float`.
  Its problem is `core.problem.NotConvertibleExactly@1 { type, toType,
  why }`, `why` a string (`it is not integral`, say).
* ``Cannot convert an `array` to `<type>`: <why>.`` -- An array which
  `as` converts to a `string`, a `blob`, or a `record`, one of whose
  elements does not fit, _why_ saying which and how, counting from `0`:
  ``element 1 is a hole``, ``element 0 is not a one-code-point `string` ``,
  ``element 2 is not an `int` from 0 to 255``, ``element 0 is not a
  `{ key, value }` record``, ``the `key` of element 1 is not a `symbol` ``,
  or ``elements 0 and 3 have the same `key` ``. Its problem is
  `core.problem.NotConvertibleExactly@1 { type, toType, why }`, as for
  numbers, `type` `@array`.
* ``Cannot use `as` with the symbol `@<name>`: write `as <class>`.`` and
  ``Cannot use `as` with the symbol `@<name>`: `as` takes a class.`` -- A
  coercion whose right-hand side is a `symbol`, as `as` took before every
  value had a class: `5 as @float`. The first names the class of the type
  the symbol names (`Float`); the second is for a symbol naming no type.
  Located at the right-hand side. Its problem is
  `core.problem.AsSymbolTarget@1 { symbol, class? }`.
* ``The target of an `as` must be a class; got <value>.`` -- A coercion
  whose right-hand side is not a class (nor a `symbol`): `5 as 7`. Located
  at the right-hand side. Its problem is
  `core.problem.AsTargetNotClass@1 { type, class? }`, the right-hand side's
  type name, and its class's name if it is an object.
* ``The method `"<method>"` converting to class `<class>` produced
  <value>.`` -- A coercion whose converting method (a value's `op as`, a
  class's `op as from`) answered with a value not an instance of the target.
  Its problem is `core.problem.AsWrongResult@1 { method, toClass, type,
  class? }`: the method's bare name (`@"op as"`), the target class's name,
  and the answer's type name and class.
* ``Cannot compare values of different types: `<type>`, `<type>`.`` -- An
  [intra-type comparison](../runtime/comparison.md#the-intra-type-comparisons)
  (`==`, `!=`, `<`, `<=`, `>`, `>=`, or `<=>`, which call the intrinsics
  object's methods of those names with `infix ` before them, or the method
  `op ==` or `op <=>` of a value) of two values of different types, the
  first value's (the method's receiver's) type named first: those compare
  only two values of one type. So `1 == 1.` reports `` Cannot compare
  values of different types: `int`, `float`. `` Only the two values
  compared, or the values of two `quant`s of one unit, can be of different
  types this way: the parts of arrays, records, and pickles are compared
  as the inter-type comparisons compare them, so `[1, "x"] == [2, 5]` is
  `false`. (The inter-type comparisons compare values of any two types.)
  The method `op :<=>:` reports the same for an argument which is not of
  the receiver's type: `(1)."op :<=>:"(1.)`. (The ordering comparisons
  order values of any two types.)
  Its problem is `core.problem.ComparedTypesDiffer@1 { first, second }`.
* ``Cannot compare quants of different units: `<unit>`, `<unit>`.`` -- An
  intra-type comparison of two [`quant`](../data-model/quant.md)s whose
  units differ, the first value's unit named first. So
  `#quant[m: 1.] == #quant[s: 1.]` reports ``Cannot compare quants of
  different units: `m`, `s`.`` Two of one unit whose values are an `int`
  and a `float` report the error of two types, above, for those values.
  Its problem is `core.problem.ComparedUnitsDiffer@1 { first, second }`.

* `Cannot compare the values: nesting too deep: more than 512 levels.` --
  A comparison, of either set, or the method `op :==:`, `op :<=>:`,
  `op ==`, or `op <=>`, on two values whose comparison goes more
  than 512 levels down, each array, record, and pickle a level: an
  implementation
  [limit](../limits.md#nesting-depth). Its problem is
  `core.problem.ComparedTooDeep@1 { max }`, and it ends the run (see
  [errors past the limits](#errors-past-the-limits)).
* <code>Arguments must not have holes; index <i>index</i> is a hole.</code> --
  The arguments of a call with an argument spread, made into one array (see
  [Flan AST types](./ast.md#apply)), where that array has a hole, which no
  argument can be. _index_ is that of the array's first hole among all
  the arguments, in plain decimal: so `it.f(...[1, void * 3])` reports
  `Arguments must not have holes; index 1 is a hole.`, located at the
  arguments (here the spread's operand, `[1, void * 3]`), and
  `it.f(0, ...[1, void])` reports index 2, located at the argument list,
  `(0, ...[1, void])`.
  Its problem is `core.problem.ArgsHaveHole@1 { index }`.
* The messages of a [stream](../runtime/streams.md)'s methods and a
  [data format](../runtime/data-formats.md)'s `write`:
  `Cannot print a string with an unpaired surrogate.` (`printStr`);
  for their [keyword arguments](./functions.md#keyword-arguments), besides
  the runtime's `` Method `.write()` takes no keyword argument `<key>`. ``
  for one they do not take (`format` included, since the format is the one
  whose `write` is called, and an unknown format is no getter of
  `core:dataFormats`),
  `` Keyword argument `<key>` must be a value of type `<expected>`; got
  `<actual>`. `` (_expected_ is one type, or two joined by "or"),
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
  be one color, as a string; got a value of type `<type>`. ``), and
  `` Cannot use a `border` palette entry without a print option `width` of
  a number of columns. `` A first argument of `write` which is not an output
  stream is `` Argument 1 of `.write()` must be an object of class
  `OutputStream`; got <what>. `` A value which the format cannot write is
  that format's encoding error, below, located at the method call. Each of
  these has a problem, listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* The messages of a [data format](../runtime/data-formats.md)'s `read` and
  an [input stream](../runtime/streams.md#input-streams)'s methods: for a
  first argument of `read` which is not an input stream, `` Argument 1 of
  `.read()` must be an object of class `InputStream`; got <what>. `` (where
  _what_ is `` a value of type `<type>` `` or `` an object of class
  `<class>` ``); for the keyword arguments of `read`
  ([the read keyword arguments](../runtime/data-formats.md#the-read-keyword-arguments)),
  besides the runtime's `` Method `.read()` takes no keyword argument
  `<key>`. `` for one it does not take (`format` included, since the
  format is the one whose `read` is called, and `split` for any format but
  `string`),
  `` Keyword argument `<key>` must be a value of type `<expected>`; got
  `<actual>`. ``,
  `` Unknown read split: `<name>`. ``, and
  `` Cannot use the keyword argument `split` with `toEnd: true`. ``;
  and for a read which the stream's source of bytes fails, as a host's
  input does with an I/O error, `` Cannot read from `<stream>`: <problem>. ``
  (or <code>Cannot read from an input stream: <i>problem</i>.</code> for a
  stream with no name), where _problem_ is what the source said: for a host's
  input, the error's code alone, such as `EIO` (the POSIX name of the error), so
  that the message is the same wherever the tool runs. Each is located at the
  method call. Input
  which `read` cannot read in its format is the format's syntax error,
  located in the input as a whole and named by the stream's name, as
  `stdin:2:5:` (see [mixing reads](../runtime/streams.md#mixing-reads)).
  Each runtime error here has a problem, listed under [the problems of
  options and I/O](#the-problems-of-options-and-io); a syntax error does not
  yet.
* The messages of a [data format](../runtime/data-formats.md)'s `parse`:
  for a first argument which is neither a `string` nor a `blob`,
  `` Argument 1 of `.parse()` must be a value of type `string` or `blob`;
  got `<type>`. ``; for a keyword argument `path` which is not a `string`,
  `` Keyword argument `path` must be a value of type `string`; got
  `<actual>`. ``; and besides the runtime's `` Method `.parse()` takes no
  keyword argument `<key>`. `` for any other keyword. Each is located at
  the method call, or at the argument. Text which `parse` cannot parse in
  its format, a `blob` which is not well-formed UTF-8, and text holding no
  value or more than one, are the format's syntax errors, located in the
  text and named by the `path` keyword argument (`text` without it), as
  `text:1:3:` (see
  [parsing text](../runtime/data-formats.md#parsing-text)).
* `` Cannot read from `<stream>`: it is closed. `` and
  `` Cannot write to `<stream>`: it is closed. `` (`an input stream` or
  `an output stream` in place of `` `<stream>` `` for a stream with no
  name) -- A read of an input stream, or a print or write to an output
  stream, which the program has [closed](../runtime/streams.md#methods).
  Located at the method call.
  Its problem is `core.problem.StreamClosed@1 { object?, kind }`, `object`
  the stream's name (absent for one with none) and `kind` `@input` or
  `@output`.
* The messages of the [file system](../runtime/file-system.md)'s methods:
  <code>Cannot open file: <i>code</i>.</code> for a file which cannot be opened,
  with the host's error code alone, such as `ENOENT` (or `Cannot open file.` if
  the host gives none); and for the keyword argument of `openWrite`, besides
  the runtime's `` Method `.openWrite()` takes no keyword argument
  `<key>`. `` for any other,
  `` Keyword argument `append` must be a value of type `boolean`; got
  `<actual>`. `` Each is located at the method call. Each has a problem,
  listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* For the keyword argument `from` of the search methods of the array-like
  types (`locate` and its kin), `` Keyword argument `from` must be a value
  of type `int`; got `<actual>`. `` and, for a negative one, `` Keyword
  argument `from` must not be negative; got `<value>`. `` Each is located
  at the method call.
* The errors of a [template](./templates.md#templates)'s holes, each located
  at the hole (from its `$` through its `}`), the argument of the
  intrinsics object's `interpolate` which the hole is:
  `` Unknown template directive: `<name>`. `` for a directive name which
  names none; `` A template hole without a directive takes no keyword
  argument `<key>`. `` and `` Template directive `<name>` takes no
  keyword argument `<key>`. `` for a keyword the hole does not take;
  `` Template directive `quote` needs a `string`; got <what it is>. `` for
  `quote` of another value; a data format's own errors, from its `write`,
  for a directive which names one (a keyword's value it rejects, or a value
  it cannot write); for its widths,
  `` Keyword argument `<key>` must be a value of type `int`; got
  `<actual>`. `` and `` Keyword argument `<key>` must not be negative; got
  `<value>`. ``; and `` Keyword argument `maxWidth` must not be less than
  `minWidth` (`<min>`); got `<max>`. `` A `minWidth` which would pad the
  hole's text past the [bound on strings](../limits.md#sizes) is
  <code>Text too long: more than <i>max</i> UTF-16 code units.</code>, located
  at the hole; a template whose whole text would pass it is the same error,
  located at the template. A hole's value which produces
  `void`, where the hole does not ask for that, is the error of a method
  argument which produces `void`, located at the value. The problems:
  `core.problem.TemplateUnknownDirective@1 { directive }`,
  `core.problem.TemplateKeywordUnknown@1 { directive?, key }` (`directive`
  absent for a hole without one),
  `core.problem.TemplateQuoteNotString@1 { type, class? }`, and
  `core.problem.TemplateMaxBelowMin@1 { min, max }`.
* `` Method `.interpolate()` needs one more piece than holes; got <pieces>
  and <holes>. `` -- A call of the intrinsics object's method
  `interpolate` with a count of pieces (its first argument's elements)
  which is not one more than its count of holes (its other arguments),
  which no template makes. Located at the first argument. Its other
  arguments' shapes are checked as any method's are, with ``Argument
  <index> of `.interpolate()` must be <what>; got <what it is>.``
  Its problem is `core.problem.TemplateHoleCount@1 { pieces, holes }`.
* ``Cannot `break`: its block has finished.`` -- A call of a
  [breaker](../runtime/breaker.md)'s method `break` once the `block` which
  made it has finished. Located at the call. The wording follows only the
  name the breaker is bound to: for `return`'s, ``Cannot return: its
  function call has finished.``; for `break`'s and `continue`'s,
  ``Cannot `break`: its loop has finished.`` and ``Cannot `continue`: its
  loop has finished.`` (whatever loop form made them); and for the
  [exit breaker](../runtime/breaker.md#the-exit-breaker)'s, `exit`,
  ``Cannot exit: the program has finished.``
  Its problem is `core.problem.BreakerFinished@1 { breaker? }`, `breaker` the
  name the breaker is bound to (`@"break return"`, `@exit`, `@"break k"`, and
  so on), absent if it has none.

### Errors as values

These are the runtime errors of [`try` and
`throw`](./try-and-throw.md#errors-as-values-try-and-throw), each located at the
`throw` unless said otherwise:

* ``Cannot throw <value>: a `throw` takes an `Error` or a pickle.`` -- A
  <code>throw <i>x</i></code> whose value is neither. _value_ is ``a value of
  type `<type>` `` or, for an object, ``an object of class `<class>` ``. Located
  at the value.
* ``Cannot throw <value>: the problem of a braced `throw` must be a
  pickle.`` -- A braced `throw` whose problem is not a pickle (an `Error`
  included). Located at the problem.
* ``Cannot use an expression which produces `void` as the problem of a
  `throw`.`` -- Located at the problem.
* ``The `cause` of a `throw` must be an `Error`; got <value>.``; ``The
  `stack` of a `throw` must be an `array`; got <value>.`` -- A braced
  `throw`'s keyword argument of the wrong kind.
* ``Cannot use keyword `<key>` in a `throw`: it takes only `cause` and
  `stack`.`` -- A `Throw` whose `keywords` record has another key, which
  only an AST built by other means than parsing can give it.

An uncaught `Error` itself is reported as a runtime error is, at the span of
its stack's first frame (with no location if its stack is empty), and with
its problem's message: the catalog's for a system problem (an entry above
which names its problem) and the compact `debug` form of any other pickle
(`#my.Oops@1{x:1}`).

**What can be caught**: every `Error` a `throw` throws, and the
system's errors converted to problems, which are the entries above that
name their problem (`Its problem is …`), or which [the problems of options and
I/O](#the-problems-of-options-and-io) list, except those [past the
limits](#errors-past-the-limits): the errors of values and calls,
such as indexing, keys, slices, method and function arguments and their
counts, keyword arguments, `void` where a value is needed, getters and methods
a value lacks, unbound and non-variable names, and finished breakers; the
errors of arithmetic (operands of different types, division by zero, a
negative exponent), of comparison (values of different types, `quant`s of
different units), of conversion and coercion (`as`, and spreads), and of
templates' holes; the errors of options, of streams and files, of the
data formats' writing (the encoding errors below), and of hashing; and a
syntax error which a call raises as the program runs, as a data format's
`parse` or `read` does (the problem `NotWellFormed`, see [syntax
errors](#syntax-errors)). The errors past the implementation's limits pass
through every `catch`, by design (see [errors past the
limits](#errors-past-the-limits)), as do a program's own syntax and AST
errors, and the errors found when a program is prepared (an unbound variable
`fvi` finds first, an import of what is not there), which arise before it
runs.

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
`array` of `symbol`s; and a yes or no is a `boolean`. A field written with a
`?` (`name?`) may be absent. A name is the bare name: a method's or a getter's
name which is not an identifier is `@"get length"`, say, where its message
writes it as a call in Flan does, `` `."get length"()` ``. A value the problem
is about is described by its `type` and, for an object, its `class` (absent
otherwise); what was wanted instead is `expected` (or `expectedClass` for a
class), and a phrase saying what was given instead, where the message reads
one, is `actual`. A conversion's target, being neither, is `toType` and
`toClass`. A data format is named by its name as a `symbol` (`format:
@fval1`), a pickle's or a hash's tag and a `quant`'s unit are `symbol`s, and a
host's error code is a `string` (`why`), its wording the host's. The problems
about one argument of a call share their first fields, `{ callee, name, index,
... }`: `callee` is `@method` for a method call and `@function` for a call of
a built-in function (whose messages word the call as `` `<name>()` `` rather
than `` `.<name>()` ``), `name` is the method's or function's name, and
`index` the argument's position, counting from 1.

### Errors past the limits

An error which says a value or text is past one of the implementation's
[limits](../limits.md) **ends the run**: what is past a stated limit is
outside what is promised, and a program which could catch such an error could
make its behavior turn on where one implementation's limits fall. Once one
is raised, all bets are off, and the run ends at once, running as little of
the program as possible: no `Error` is made of it, no `catch` catches it, and
no `finally` runs on its way out. Uncaught, each is reported as before. Not catchable, then, and ending the run;
in the future, the plan is that such an error, which ends its vat, can be
caught from a different vat with access to that one (one which made it, say),
the problem crossing between them as data.

The runtime errors past the limits, with their problems (each `{ max }`, the
limit, an `int`), which `core:errors`' `messageOf()` renders as it does any
system problem's:

* `` `int` too large: more than <max> bits. `` --
  `core.problem.IntTooLarge@1`.
* <code>Text too long: more than <i>max</i> UTF-16 code units.</code> --
  `core.problem.TextTooLong@1`.
* <code>Array too long: more than <i>max</i> elements.</code> --
  `core.problem.ArrayTooLong@1`.
* <code>Cannot compare the values: nesting too deep: more than <i>max</i>
  levels.</code> -- `core.problem.ComparedTooDeep@1`.
* <code>Cannot write the value: nesting too deep: more than <i>max</i>
  levels.</code> -- `core.problem.WrittenTooDeep@1`.
* <code>Cannot write the value: its text would be more than <i>max</i> UTF-16
  code units.</code> -- `core.problem.WrittenTooLong@1`.

The syntax errors past the limits end the run the same way, when a data
format a program calls raises one: `` `int` too large ``, `Array too long`,
`Nesting too deep`, `Payload too long`, and `Token too long` (see the [syntax
error catalog](#syntax-error-catalog)). So does the engine's own failure past
a bound of its own (its stack, its heap), as it did before.

The limits themselves are values a program can read, in
[`core:implementation`](../runtime/implementation.md)'s `limits`.

### The problems of options and I/O

The problems of the errors of options (print options, `--tty`, and keyword
arguments), of streams and files, and of reading, which the entries above
state in groups. The field `subject` says what the options are of, as the
message words it: `@print` (`Print option`), `@keyword` (`Keyword
argument`), or another name (`@tty`, `The tty option`). The field `why`
holds what a host said went wrong, its error code alone (`EIO`, `ENOENT`):
its wording is the host's, not the catalog's.

* `` <Option> `<key>` must be a value of type `<expected>`; got
  `<actual>`. `` -- `core.problem.OptionWrongType@1 { subject, key,
  expected, type }`, `expected` an array of the type names.
* `` <Option> `<key>` must be <expected>; got <actual>. `` --
  `core.problem.OptionWrongValue@1 { subject, key, expected, actual }`,
  `expected` and `actual` strings, the phrases the message reads.
* `` <Option> `<key>` must be <expected>: <problem> `` --
  `core.problem.OptionNotWellFormed@1 { subject, key, expected, why }`,
  `expected` and `why` strings.
* `` <Option> `<key>` must not be negative; got `<value>`. `` --
  `core.problem.OptionNegative@1 { subject, key, value }`.
* `` Cannot use the <option> `<key>` with the format `<format>`. `` --
  `core.problem.OptionNotForFormat@1 { subject, key, format }`.
* `` Cannot use the <option> `<key>` with `<other>`. `` --
  `core.problem.OptionExcluded@1 { subject, key, other }`, `other` a string,
  the other option as the message writes it (`toEnd: true`).
* `` Unknown <option>: `<key>`. `` --
  `core.problem.OptionUnknown@1 { subject, key }`.
* `` Unknown <subject> color: `<name>`. `` and `` Unknown <subject> width:
  `<name>`. `` -- `core.problem.ColorUnknown@1 { subject, name }` and
  `core.problem.WidthUnknown@1 { subject, name }`.
* `` Unknown print format: `<name>`. ``, `` Unknown print layout:
  `<name>`. ``, and `` Unknown read split: `<name>`. `` --
  `core.problem.PrintFormatUnknown@1 { name }`,
  `core.problem.PrintLayoutUnknown@1 { name }`, and
  `core.problem.ReadSplitUnknown@1 { name }`.
* `` Cannot use a `border` palette entry without a print option `width` of
  a number of columns. `` -- `core.problem.BorderWithoutWidth@1 {}`.
* `Cannot print a string with an unpaired surrogate.` --
  `core.problem.UnpairedSurrogateNotPrintable@1 {}`.
* `` Cannot read from `<stream>`: <problem>. `` --
  `core.problem.StreamReadFailed@1 { object?, why }`, `object` the stream's
  name (absent for one with none).
* <code>Cannot open file: <i>code</i>.</code> and `Cannot open file.` --
  `core.problem.FileOpenFailed@1 { why? }`, `why` absent when the host gave
  no code.
* <code>Cannot read: <i>problem</i>.</code> -- A tool's own input failing, which
  the tool names before the message (see [In `fvi`](#in-fvi)):
  `core.problem.ReadFailed@1 { why }`.

### FVAL1 encoding errors

Writing a value as FVAL1 is a runtime error for a value with a pickle tag
outside the [type tag syntax](../data-model/README.md#tags)
(<code>(<i>prefix</i>.)&#42;<i>name</i>@<i>version</i></code>): one with no
version, such as `widget` or `core.DataFormat`, or one which only the quoted
syntax can write; and for one with a hash tag outside the [tag
syntax](../data-model/README.md#tags)
(<code>(<i>prefix</i>.)&#42;<i>name</i>(@<i>version</i>)?</code>, the version
required when there is a prefix), or with a `quant` unit outside the tag syntax.
The [runtime library](../runtime)'s values are errors this way. The [`debug`
form](../formats/debug.md) writes all of them. The message has a location only
when it comes from a method call, such as a data format's `write`:

* `` Cannot write the pickle tag `<tag>` as FVAL1. `` -- A pickle's tag.
  Its problem is `core.problem.TagNotWritable@1 { format, kind, tag }`, with
  `format: @fval1` and `kind: @pickle`.
* `` Cannot write the hash tag `<tag>` as FVAL1. `` -- A hash's algorithm tag.
  Its problem is `core.problem.TagNotWritable@1 { format, kind, tag }`, with
  `format: @fval1` and `kind: @hash`.
* `` Cannot write the quant unit `<unit>` as FVAL1. `` -- A `quant`'s unit.
  Its problem is `core.problem.QuantUnitNotWritable@1 { format, unit }`, with
  `format: @fval1`.
* `` Cannot write a value of type `<type>` as FVAL1. `` -- An
  [identity-bearing object](../runtime/README.md#identity-bearing-objects),
  which is not data: _type_ is `iota` or `object`.
  Its problem is `core.problem.TypeNotWritable@1 { format, type }`, with
  `format: @fval1`.

### FVJ1 encoding errors

Writing a value as [FVJ1](../formats/fvj1.md) is a runtime error for a value
with a tag the format cannot carry, and for a `quant` it has no form for. The
message has a location only when it comes from a method call:

* `` Cannot write the pickle tag `<tag>` as FVJ1. `` -- The tag is outside the
  [type tag syntax](../data-model/README.md#tags), as for FVAL1 above. The names
  of FVJ1's own forms (`hole`, `object`, `quote`), having no version, are errors
  this way, and so are the [runtime library](../runtime)'s values.
  Its problem is `core.problem.TagNotWritable@1 { format, kind, tag }`, with
  `format: @fvj1` and `kind: @pickle`.
* `` Cannot write a value of type `<type>` as FVJ1. `` -- An
  [identity-bearing object](../runtime/README.md#identity-bearing-objects),
  as for FVAL1 above.
  Its problem is `core.problem.TypeNotWritable@1 { format, type }`, with
  `format: @fvj1`.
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
  Its problem is `core.problem.Fvj1TagIsQuantForm@1 { tag, unit }`.
* `` Cannot write the hash tag `<tag>` as FVJ1. `` -- A hash's algorithm tag
  outside the [tag syntax](../data-model/README.md#tags), as for
  FVAL1 above.
  Its problem is `core.problem.TagNotWritable@1 { format, kind, tag }`, with
  `format: @fvj1` and `kind: @hash`.
* `` Cannot write a `quant` with the unit `<unit>` as FVJ1: FVJ1 has a form only
  for `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`. `` -- A
  `quant` whose unit is not one of the standard quant units.
  Its problem is `core.problem.Fvj1QuantUnitUnsupported@1 { unit, units }`,
  `units` an array of the standard units.
* `` Cannot write a `quant` with the unit `<unit>` as FVJ1: expected a value of
  type `int`; got `float`. `` -- A `quant` under one of the standard quant
  units whose value is a `float`.
  Its problem is `core.problem.Fvj1QuantValueNotInt@1 { unit, type }`.

#### Payload problems

What is wrong with the payload of a pickle under a [standard pickle
tag](../data-model/standard-pickle-tags.md), as the FVJ1 encoding error
above states it. The payload is
checked in this order, and the first problem found is the one reported: its
type; each property, in key order, for whether the tag allows it and then for
its type; each required property, for its presence; `algorithm`, for being
non-empty; and then, for `Unavailable@1`, the reason, the error kind, and
which properties go with the reason. The problems:

* `` expected a value of type `<expected>`; got `<actual>`. `` -- The payload
  is not of the type the tag takes, a `record`.
* `` unexpected property `<key>`. ``
* `` `<key>` must be a value of type `<expected>`; got `<actual>`. ``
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

* `` Cannot write a value of type `<type>` as JSON. `` -- The type has no JSON
  form: `int` (JSON has only floats), `undefined`, `symbol`, `blob`,
  `hash`, `pickle` (the [runtime library](../runtime)'s values
  included), `iota`, and `object`.
  Its problem is `core.problem.TypeNotWritable@1 { format, type }`, with
  `format: @json`.
* `` Cannot write the float `<text>` as JSON. `` -- The float is `nan`,
  `infinity`, or `-infinity`, which JSON has no number for.
  Its problem is `core.problem.JsonFloatNotWritable@1 { text }`, `text` a
  string, the float as Flan writes it.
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
