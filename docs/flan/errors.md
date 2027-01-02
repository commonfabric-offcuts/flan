Errors of the formats and Flan
==============================

Three kinds of error are part of the formats and Flan: a **syntax error**,
reported when text does not parse as a value or as a program; an **AST
error**, reported when a value given as a program's AST is not one; and a
**runtime error**, reported when a program cannot be evaluated, or a value
cannot be written in a format. This page specifies all of them together, since
FVAL1 and Flan share one syntax, and the formats and Flan share one data model.
It states when each error arises, where it is located, and the exact text of
every message. It has the [syntax errors](#syntax-errors) of FVAL1 and Flan,
which share one catalog; the [Flan AST errors](#flan-ast-errors); the
[syntax errors of JSON](#json-syntax-errors)
and FVJ1; the [runtime errors](#runtime-errors) of Flan, and the encoding
errors of writing a value in FVAL1, FVJ1, or JSON; and how `fvi` reports
them all ([in `fvi`](#in-fvi)). The `flan` command's reports are in its
[manual](../tools/flan.md).

The texts are part of the specification. An implementation must produce them
exactly, character for character, so that a user (or a test) sees the same
report from every implementation. The [conformance suite](../../conformance)
checks them: a case whose command must fail (a nonzero exit status) may state
the expected syntax error on stderr, and an `error` access line may state the
expected runtime error, and an implementation must match both.

An implementation also reports misuse of its own programming interface, such as
an argument of the wrong host-language type, in whatever way is idiomatic for
its host. Those reports are about the implementation, not the formats or
Flan, and this page does not specify them.

## Quoting in messages

A message quotes what it is about between backticks, in one of two forms, which
depends on what is quoted. In either, every character which is not graphic is in
a `\u{...}` escape, so that no message holds such a character as itself, and
every message can be printed. A character is not graphic if its Unicode general
category is one of the other characters (`C`: a control, format, surrogate,
private-use, or unassigned code point), a line separator or a paragraph
separator (`Zl`, `Zp`), or a space separator (`Zs`) other than the space itself,
`U+0020`. So a tab, an escape character, `U+009B` (a C1 control), `U+00A0`,
`U+2028`, `U+E000`, `U+FEFF`, and an unpaired surrogate are not graphic, and `é`
and `😀` are. The escape has the code point in minimal lower case hex, one escape
holding each run of such characters, their code points separated by `,`
(`\u{9b,2028}`), as a string literal may write it. The categories are those of
the [version of
Unicode](../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version)
which the release provides.

The two forms:

* **As written**, for what the message quotes as text written in a syntax:
  * A token or a word of the text: ``Unexpected token `2` after the value.``,
    ``Invalid number: `1e_`.``; and a character of the text, on its own, whole,
    one outside the Basic Multilingual Plane included, in ``Unexpected
    character: `<char>`.`` and ``Invalid escape: `\<char>`.``. So a string
    after the value, with a tab in it, is ``Unexpected token `"a\u{9}b"` after
    the value.``
  * A name of a variable of any kind, of a function, a class, or a guard, of an
    object whose method or getter a program calls, of a keyword argument, or of a
    method or a getter. An identifier is shown as it is. Any other name has one
    of two forms:
    * A string literal, where the name is alone between the backticks. So it is
      where the message says what kind of thing it names (``Unused function
      `"a b"`: ...``), or where only a name can be meant (``Cannot declare
      `"a b"` twice.``). So too is each name of a dotted one (``Cannot assign to
      import `"a b"."x y"`.``), and the name in a call
      (`` `."get length"()` ``). A name which is a [reserved
      word](./grammar.md#reserved-words) is also shown so, but for one after a
      `.`, where a program may write the word as it is: ``Unbound variable:
      `"import"`.``, `` `.import()` ``. A name which the system makes is no
      different: ``got a value of class `"metaclass Int"`.``
    * The `#ident(...)` form, for a variable in the text of a program: what is
      between the backticks is more of the program than the name (`` `block
      #ident("a b")` ``), or is what is to be written in one. So a message can
      have both forms: ``Cannot declare `"a b"` without a value: only `let
      ?#ident("a b")` may omit it.``

    What `this` or `class` refers to is shown as the word, and the breaker of a
    named block as `breaker` and the block's name. The content
    of the string literal, in either form, is as the next form shows a string.
  * A value whose class may vary, in its rendering in Flan's own syntax, so a
    string shows with its double quotes, as in `` `"x"` ``, and an `int` as
    `` `5` ``.
* **As a string**, for anything else the message quotes from a value or from
  the text read, which may be any string: a key, a tag or a unit, a
  stream's name, a source, a command-line option or argument, and any other name
  or word which stands for itself. It is the string's
  content as a single-line string literal writes it in the compact form of the
  [canonical output
  syntax](../../src/flan-system/skeletons/core/base/String.flan#canonical-output-syntax),
  without the quotes, but with every character which is not graphic in a
  `\u{...}` escape: `\"`, `\\`, `\n`, `\r`, `\t`, and `\e` for the characters
  with escapes of their own, and a `\u{...}` escape for every other one, a C1
  control, `U+2028`, and `U+FEFF` among them. So a key of an escape character, a
  C1 control, and an `a` is ``Duplicate key: `\e\u{9b}a`.``, in every format.
  (Given twice as a keyword, which is a name, it is ``Cannot give the keyword
  argument `"\e\u{9b}a"` twice.``, in a message of FVAL1 and in a program
  alike.)

What a message holds but does not quote is unchanged, but for the characters
which are not graphic, which are in escapes there too. That is so of the path
which its location begins with; the name of a source which it begins with (as a
line which [`fvi`](../tools/fvi.md#errors-and-exit-status) writes for an error
in reading or running against a source does: `(stdin): ...`, <code>fvi:
<i>path</i>: ...</code>); a phrase which it includes (what an argument must be,
say); and the compact `debug` form which is the message of a program's own
problem (see [errors as values](#errors-as-values)). If such a phrase quotes
something, that is in one of the two forms: a key in a problem's `why`, say, is
as a string. So the message for a palette record with a key of `a`, a newline,
and `b` is ``Argument 1 of `resolvePalette()` must be a palette record: Unknown
span kind: `a\nb`.`` A number which a message holds for a value, quoted or not,
is written in the canonical output syntax of the value's type,
[`int`](../../src/flan-system/skeletons/core/base/Int.flan#canonical-output-syntax)
or
[`float`](../../src/flan-system/skeletons/core/base/Float.flan#canonical-output-syntax):
an `int` exactly, whatever its size, so that a `width` of `9007199254740993` is
``Print option `width` must be an integer from 50 through 10000, or `@none`;
got 9007199254740993.``

Where a message changes the case of a letter, it does so only for an ASCII
letter. So that change, unlike the escapes, does not depend on Unicode data. A
format's name, which a message writes in capitals (`FVAL1` for `@fval1`), has
each lowercase ASCII letter (`a` through `z`) capitalized, and every other
character as it is; and where a message begins with what it holds, as one of
[`PartWrongClass`](#partwrongclass) begins with its `part`, the first character
is capitalized if it is a lowercase ASCII letter, and is otherwise as it is. So
a `part` of `"ß"` begins its message as itself: ``ß must be a `String`; got a
value of class `Int`.``

## Syntax errors

A syntax error's message has the form

<pre>
<i>line</i>:<i>column</i>: <i>message</i>
</pre>

where _line_ and _column_ locate the problem in the text and _message_ is
one of the syntax error texts: those [below](#general-and-token-errors),
and those on each construct's page.
When the text came from a source which has a name, such as a file (see [the
names of sources](#the-names-of-sources)), the message begins with that name and
a colon instead: <code><i>path</i>:<i>line</i>:<i>column</i>:
<i>message</i></code>. The location (path if any, line, and column) is also
available to a program as data, apart from the message.

A syntax error which a data format raises as a program runs (its `parse` or
`readToEnd`, or its reader's `read`, see [data
formats](../../src/flan-system/skeletons/core/dataFormats.flan)) is an
[`Error`](./try-and-throw.md#errors-as-values-try-and-throw) a `catch` catches.
Its problem is `core.problem.NotWellFormed@1 { formatName?, message, path?,
line?, column? }`: `formatName` the format's name (`@fval1`, `@flanCode`,
...), `message` the text from the catalog below, and `path`, `line`, and
`column` where in the text it is, as the message gives them (each absent
where the message has no such part). Its message is that of the syntax error,
with its location. If nothing catches it, the report is only that message, with
no location in the program. Its stack has the call which raised it.

```console
$ flan --eval 'try { => dataFormats.fval1.parse("[") } catch (e) { => e.problem }'
#core.problem.NotWellFormed@1 {
  column: 2,
  formatName: @fval1,
  line: 1,
  message: "Expected a value.",
  path: "(text)"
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
  [`let`](./declarations.md#let-declarations-and-assignments) declarations,
  [class members](./classes.md#instance-variables), and [guard
  checks](./guards.md#guard-checks), tried ahead of `:`) and
  `...`, which
  begins a [spread entry](./expressions.md#expressions): three dots in a row are
  one `...` token, tried ahead of a `.`, so `....x` is `...` and `.x`, and
  `....5` is `...`, `.`, and `5`. In FVAL1 text there is no `::` or `...`
  token: two colons are two `:` tokens, and three dots are three `.` tokens.
* A number: a digit, or a sign (`+` or `-`) where a sign begins a number (see
  the next item), and then the longest run of digits, letters, `_`, and each
  `.` which a digit directly follows; plus, right after a decimal exponent's
  `e` or `E`, a sign and the run after it. A `+` or `-` anywhere else in it ends
  the number, so `1+1` is the two number tokens `1` and `+1`. It is classified
  afterward, so `1x` and `1.0_` are number tokens which are not valid numbers.
* Where a sign begins a number differs between FVAL1 text and a program. In
  FVAL1 text, every `+` or `-` begins one, whatever is before or after it, so
  the run after the sign may be empty or begin with a letter: `-` and `-x` are
  number tokens there, which are not valid numbers. In a program, a sign begins
  a number only directly before a digit or the word `infinity` or `nan`, and
  only where the token before it is not one which ends an operand: a number, a
  string, a symbol, a word, a closing `)`, `]`, or `}`, or a template's closing
  backticks. Any other `+` or `-` there is, or begins, an operator's token: a
  [prefix operator](./operators.md#prefix-operators)'s, or after an operand a
  binary operator's (`-`, or the `-=` of an assignment). So `-x` is two tokens
  in a program and one invalid number in FVAL1 text, and `x -1` is three tokens
  in a program. The runs of digits inside the brackets of a `blob` or `hash`
  value (below) are tokens of their own, none of those kinds, and a hash's
  quoted tag is a string: in a program, `#0x[01 -1]` has the token `-1` after
  the digits, as in FVAL1, while `#0x["x" -1]` has the token `-` after the tag
  (``Unexpected token `-`; expected `:`.``).
* A string, in either
  [form](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax):
  a single-line string, from `"` through the matching `"`, or a multi-line
  string, from its opening run of quotes through its closing run. Its contents
  are tokenized as runs of ordinary characters and escape sequences, so an
  invalid escape is located at its backslash.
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
* In a **tag's place**, a word takes the continuation a symbol's name has, so
  that an unquoted tag, key, or unit is one token: `a.b.c@2` is one word there,
  and the tokens `a`, `.`, `b`, `.`, and `c@2` anywhere else. A tag's place is
  the token which begins right after a pickle's `#`, with nothing between them
  (its tag); the first token of each entry of a record (its key); and the first
  token inside the parentheses of a `quant` (its unit) or the brackets of a
  `#hash[...]` (its tag). No other token is in one: not the token after a
  pickle's tag, where its payload begins, nor the token after `#0x`, `#base64`,
  `#char`, `#quant`, `#hash`, or a message's `#.`. So `#base64 a.b` has the
  token `a` where the `[` is required (``Unexpected token `a`; expected `[`.``),
  as `#T@1 a.b` has it where the payload begins, and `#.a.b()` has the name `a`
  and then a `.` where the `(` is required; while `{ a.b: 1 }` has the one key
  `a.b`, which is not a valid one (``Invalid record key: `a.b`.``).

The base of a
[`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax) or
[`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#fval1-syntax)
value comes right after the `#`: `0x` is read from the text itself, and `base64`
is a word. Inside the brackets, the tokens are runs of digits and punctuation:
for hex, runs of word characters (validated as hex digits, the runs taken
together); for base64, runs of base64url characters, extended with `+`, `/`
(where it begins no comment), and `=` so that digits written in standard base64
or with padding are reported as such. The first run inside the brackets also
takes in a `.` or `@` and what follows it, as a tag would, and is a hash's tag
if a `:` follows it. Any other character there begins the token it would begin
outside the brackets, so that a hash's quoted tag is a string, and a wrong
token is quoted whole: in hex, the `-1` of `#0x[01 -1]` is a number. Whitespace
and comments between tokens are not tokens. A character which begins no token
at all (such as `'`, `$`, or a lone `=`) is an error in itself.

### The names of sources

A file is named by its path, as it was given. A thing which has no name of its
own, and which the system has to call something, has a name in parentheses, so
that it is not taken for a name which someone gave, such as a file's. So these
are the names of the sources which have none, in a location, in a
[span](./ast/spans.md)'s `path`, and in the `path` of a problem:

* `(program)`: the program which a command line gives the text of, as
  `flan --eval` and `fvi` take one.
* `(stdin)`: the text of the standard input. The stream which it is read from is
  an object with a name of its own, `stdin`, which an error of the stream
  itself has: ``Cannot read from `stdin`: it is closed.``
* `(text)`: the text given to a data format's `parse()`, with no `path`.
* `(prelude)`: the `prelude` given to `flanCode.parse()`.
* <code>(entry #<i>N</i>)</code>: the N-th entry of an [interactive
  session](../tools/flan.md#interactive-session).
* <code>(argument #<i>N</i>)</code>: the N-th argument of a program which `fvi`
  runs, where it reads [arguments](../tools/fvi.md#arguments) as values.
* <code>(value #<i>N</i>)</code>: the value of `fvi`'s N-th `--read-value`.

As a [project](./imports.md#projects) runs, each of its files has the name of
its module in place of its path, such as `project:parser.tokenizer`, and the
project file has `project:project` (see [locations in a
project](./imports.md#locations-in-a-project)).

The names of an anonymous function and class, `(anonymous)`, and of a
[guard](../../src/flan-system/skeletons/core/guards.flan#naming) with none,
such as `(union guard)`, are of the same kind.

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

### Which error is reported

A text with several syntax errors in it is reported with one, the first: an
error is reported as soon as the text up to and including some token can't be
the beginning of any well-formed text, whatever is wrong with what follows.
Where one token shows two errors at once, the one reported is the one located
first. (Only [`flan --check`](../tools/flan.md#more-than-one-syntax-error)
reports more than one.)

```console
$ flan --eval 'f(k: 1, k: 2 blorp)'
(program):1:9: Cannot give the keyword argument `k` twice.

$ flan --eval 'f(k: 1, x blorp)'
(program):1:9: Cannot put a positional argument after a keyword argument.
```

In the first, the second `k:` can't be right, whatever comes after it. In the
second, `x` alone could have begun a keyword argument, `x: 2`; the `blorp` shows
that it is a positional argument, and is itself unexpected, and `x` comes first.

Four kinds of errors come later than that:

* A record literal's repeated keys, which are looked for once its `}` is read
  (see `Duplicate key`, [below](#something-present-but-wrong)).
* An [impossible literal](./expressions.md#expressions), which is looked for
  once the whole of the literal or the argument list is read: `[...3, 1 2]`
  reports the `2`, and `[...3, 1]` the `3`. Of several in one, the first is
  reported. In a record, they are looked for before its repeated keys:
  `{ a: 1, a: 2, ...3 }` reports the `3`.
* What is wrong with an [FVJ1](../formats/fvj1.md) value other than its JSON,
  which is looked for once all of the value's JSON is read:
  `fvj1:[{"/a b": 2}, ]` reports the `]`, and `fvj1:[{"/a b": 2}]` the reserved
  key.
* What is checked of a whole program, once it has no other syntax error. That
  includes that each name used is bound, and each name declared is used; that a
  `break` has a loop around it; that no statement is
  [unreachable](./blocks.md#unreachable-statements); that the word `void` is not
  where a value is required; and most of the rules of a
  [class](./classes.md#errors)'s members and variables.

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

What a message quotes from the text or the value (a token, a word, a
character, a name, a key, a value) appears between backticks, as [quoting in
messages](#quoting-in-messages) states.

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
  * `` `:` `` -- after a record key, after a hash tag which is a string or is
    that of a `#hash[...]`, or after a `quant`'s unit.
  * `` `(`, `[`, or `{` `` -- after a pickle tag, where the payload
    begins.
  * `` `)` `` -- after the payload in parentheses of a pickle, in FVAL1, and
    after the value of a `quant` (`#quant(si.meter@1: 1 2)`) or what is in the
    parentheses of a `char` (`#char("a" "b")`). (In a program,
    those parentheses hold an expression, which ends as a parenthesized
    expression does, with `` `)` ``.)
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
  * ``an import source, `<scheme>:<path>` ``, `` `:` right after the scheme ``, or
    ``an identifier right after the `.` `` -- in the source of an
    [import](./imports.md#imports), whose tokens have nothing between them.
  * `end of statement`, or `` end of statement or `}` `` in a block or a class's
    body -- after a statement or a member which no operator may go on with, when
    something follows it on its line: an [import](./imports.md#imports), the
    [declaration of a project](./imports.md#declaring-a-project), an [export of
    a module](./imports.md#exporting-a-module), a `let` with no value (`let ?x
    1`), a class's member, and a statement which ends with a [guard
    check](./guards.md#guard-checks) (`x :: Int y`). Always the `Unexpected
    token` form.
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
    [message](../../src/flan-system/skeletons/core/base/Message.flan#fval1-syntax),
    FVAL1's included, its name and each keyword.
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
  * `` `{` `` -- where a block, or a class's body, is required, such as after
    `try`, after the condition of an `if`, or after a class's name.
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
    expression), and, in FVAL1, the value of a `quant`
    (`#quant(si.meter@1: "1")`, `#quant(si.meter@1: (1))`). (In a program, that
    is an expression.)
  * ``a string, a symbol, or an `int` `` -- in FVAL1, in the parentheses of a
    `char` (`#char(1.0)`). (In a program, that is an expression, and has an
    error of its own.)
  * `a unit` -- where a `quant`'s unit is required, first inside its
    parentheses.
  * `a record key` -- where a record key is required.
  * `a tag` -- where a pickle or hash tag is required. After a
    pickle's `#`, it is `Expected a tag.` located just past the `#`
    whenever whitespace or a comment comes next, whatever follows, since the
    tag must immediately follow the `#` (as with the symbol case above).
  * `` `[` `` -- after the base of a `blob` or `hash` value (`#base64(1)`), and,
    in a program, after `#hash` (`#hash(1)`).
  * `` `(` `` -- after the `#quant` of a `quant` (`#quant {}`) or the `#char` of
    a `char`, but for a `[`, which has an error of its own, below.
  * `` `]` `` -- after the `blob` of a `#hash[...]`.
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
  `Unexpected token`.) The character is shown as [quoting in
  messages](#quoting-in-messages) states: one that is not graphic, such as
  `U+FEFF`, as its `\u{...}` escape.
* ``Control character `\u{<hex>}` in a string must be escaped.`` -- An ASCII
  control character (`U+0000` through `U+001F`, or `U+007F`) other than a tab or
  one of a line break, appearing raw inside a string literal. _hex_ is
  the code point in minimal lower case hex. Located at the character.
* <code>Cannot begin a line of a multi-line string with <i>count</i> quotes; the
  string opens with <i>opening</i>.</code> -- A line of a [multi-line
  string](../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings)
  begins, after any spaces and tabs, with a longer run of quotes than the string
  opens with. Located at the run. Where a `-` is directly before the run, the
  message reads ``with `-` and <count> quotes``, and is located at the `-`.
* ``Cannot use `-` to end a multi-line string with no lines.`` -- The
  closing run of a multi-line string has a `-` before it, which takes off the
  last content line's newline, and the string has no content lines. Located
  at the `-`.
* ``Cannot use `-` to end a multi-line string whose last line ends with `\`.``
  -- The closing run of a multi-line string has a `-` before it, and the
  last content line ends with a `\`, which has suppressed its newline
  already. Located at the `-`.
* `A line of a multi-line string must match the indentation of its closing
  quotes.` -- A line of a multi-line string which holds more than spaces and
  tabs does not begin with the indentation of the closing run. Located at the
  start of the line.
* ``Unexpected word: `<word>`.`` -- A word which is not one of `true`, `false`,
  `null`, `undefined`, `infinity`, or `nan`, where a value was expected: in
  FVAL1 text, and in a program for `as` (`[as]`), the
  [coercion operator](./operators.md#the-coercion-operator-as), which is not an
  operand. Includes a keyword run together with more word characters, such as
  `truefalse`.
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
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics));
  _max_ is 1024. The same text for an object key in JSON, JSONC, or FVJ1 text.
  Located at the literal or key. Made at run time, the same is the catchable
  [`SymbolTooLong`](#symboltoolong).
* ``Invalid record key: `<word>`.`` -- An unquoted record key (a word or number
  token) which is neither in the tag syntax nor a minimal whole number, such
  as `01`, `a.b` (a prefixed name with no version), or `a@0`.
* `` Duplicate key: `<key>`. `` -- A record literal naming one key twice,
  however it is written: `{ a: 1, "a": 2 }`. In Flan, that is so whatever the
  values are, and a shorthand entry names its key too: `{ a: x, :a }`. But a key
  in parentheses, a spread entry, and a `delete` entry repeat nothing (see the
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
  page). _key_ is shown as [quoting in messages](#quoting-in-messages) states.
  Located at the first key which repeats an earlier one. The check is made when
  the record's closing `}` is read, so any syntax error before that point, a
  duplicate key in a nested record included, is the one reported. JSON and FVJ1
  objects have the same message, [below](#json-syntax-errors).
* ``Invalid tag: `<word>`.`` -- An unquoted pickle or hash tag, or `quant`
  unit (for a pickle or a unit, a word or number token; for a hash, the
  first run inside the brackets, which a `:` follows) whose name is not a
  `.`-joined sequence of identifiers, such as `a.1` or `a.1_`, or, for a
  hash, `x-y` or a run of digits written before a `:` (`#0x[01:02]`). Also a
  `#` followed by a decimal digit, which begins a
  [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax)
  or
  [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#fval1-syntax)
  value in hex, with something other than its base `0x` (`#0X[01]`, `#0b[01]`,
  `#1abc(1)`); there _word_ is the run of letters, digits, and `_` after the
  `#`, located just past the `#`.
* ``Invalid tag version: `<word>`.`` -- A pickle or hash tag, or `quant`
  unit, whose
  <code>@<i>version</i></code> is not a decimal integer of at least 1 with no
  leading zero, such as `Abc@0`, `Abc@01`, or `Abc@`.
* ``Cannot use the pickle tag `<tag>` in FVAL1: it is not a valid type tag.`` --
  In FVAL1, a pickle tag outside the [type tag
  syntax](./values.md#tags): any quoted tag (`"Odd Tag"`, and
  `"Abc@1"` too), which Flan reads; or an unquoted one with no version, such as
  `com.example.Draft`, which Flan reads too, or `widget`, which Flan reports as
  the next entry states. _tag_ is as written, quotes included. A tag malformed
  in both syntaxes is `Invalid tag` or `Invalid tag version` instead.
* ``The pickle tag `<word>` must be quoted: write `#"<word>"`.`` -- In Flan, a
  `#` followed by an identifier other than `base64`, `char`, `hash`, and `quant`
  (which begin a [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan)
  or a [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan) in base64,
  a [`char`](../../src/flan-system/skeletons/core/base/Char.flan), a `hash` of a
  `blob`, and a
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan)), an unquoted
  tag of a single component with no version, whatever comes after it:
  `#widget(1)`, `#Foo`, and `#Foo + 1` alike. Such a pickle tag is written
  quoted (see
  [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax)).
  _word_ is as written.
* ``Cannot use the hash tag `<tag>` in FVAL1: it is not a valid tag.`` -- The
  same, for a hash's algorithm tag outside the
  [tag syntax](./values.md#tags), such as `"x-y"` or `a.b`.
* ``Cannot use a `[` after `#char`: write `#char(<value>)`.`` -- A
  [`char`](../../src/flan-system/skeletons/core/base/Char.flan#fval1-syntax)
  whose content is in brackets. Located at the `[`.
* ``Cannot use an expression which produces `void` as <use>.`` -- In a program,
  the word `void` where a value is required (see [producing
  `void`](./evaluation.md#producing-void)). Located at the `void`. _use_ says
  what the value is for: `an argument`, `a keyword argument`, `an operand`,
  `a bracket key`, or `a slice bound`; `the receiver of a call` (or of
  `a method call`, `a getter call`, `a bracket form`, `a slice form`, or
  `an applied message`), or ``the class of a `new` ``; `a message to apply`;
  `a test`, of an `if`, a `while`, a `?:`, or an `&&` or `||`;
  `the value of a variable`; `a class's superclass`;
  `the value which a guard checks`; or ``the problem of a `throw` ``. For
  `the result of this block` and `the result of this function`, the message ends
  with ``; to give none, write `=> ?void`.`` For ``the value of a `return` ``
  and ``the value of a `break` ``, it ends with
  ``; to give none, write `return`.``, or the same with `break`, or `break k`
  for a block named `k`. In the parts of a literal form, _use_ is what an
  [impossible literal](./expressions.md#expressions)'s error has. Any other
  expression which produces `void` there is the runtime error
  [`VoidUsed`](#voidused).
* ``A `char` must be one code point; got a `<type>` of <length> code points.``
  -- A `#char(...)` form whose argument is a literal `string` or `symbol` of no
  code points, or of more than one. Located at the argument. For an argument
  which is not a literal, this is the runtime error
  [`NotConvertibleExactly`](#notconvertibleexactly).
* ``Code point out of range: `<number>`.`` -- A `#char(...)` form whose
  argument is a literal number which is less than `0` or more than `0x10ffff`.
  _number_ is as written, or in a program, in decimal. Located at the number.
  For an argument which is not a literal, this is the runtime error
  [`NotConvertibleExactly`](#notconvertibleexactly).
* ``Char content must be a `Char`, an `Int`, a `String`, or a `Symbol`; got a
  value of class `<class>`.`` -- In a program, a `#char(...)` form whose
  argument is a literal of another type. Located at the argument. For an
  argument which is not a literal, this is the runtime error
  [`NotConvertible`](#notconvertible).
* The text of a runtime error, for an [impossible
  literal](./expressions.md#expressions): a literal form with an invalid part,
  where that part is itself a literal or `void`. Located at the part.
  They are those of [`PartWrongClass`](#partwrongclass), for a part of a pickle,
  a `quant`, a `#hash[...]`, or a message;
  [`RecordKeyWrongClass`](#recordkeywrongclass), for a record's key, or a
  keyword; [`IndexNotInt`](#indexnotint), for an indexed entry's index;
  [`NotConvertible`](#notconvertible) and
  [`NotConvertibleExactly`](#notconvertibleexactly), for a spread;
  [`ArgsHaveHole`](#argshavehole), for a spread among arguments, whose _index_
  is then the hole's in the array which is spread; and
  [`VoidUsed`](#voidused), whose _use_ is `an array element`, `an index`, `a
  count of holes`, `a record key` (a keyword's too), `a record's value`, `the
  operand of a spread`, `a message argument`, `a keyword argument`, or a part of
  a form by its name, such as `the quant value`.
  Where the same thing has a syntax error of its own here, it is that one.
* ``Cannot use a `[` after `#quant`: write `#quant(<unit>: <value>)`.`` -- A
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#fval1-syntax)
  whose unit and value are in brackets, as a sequence's elements are. Located at
  the `[`.
* ``Cannot use the quant unit `<unit>` in FVAL1: it is not a valid tag.`` -- The
  same, for a
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#fval1-syntax)'s
  unit outside the tag syntax, such as `"x-y"` or `a.b`.
* ``Unknown format prefix `<prefix>`.`` -- An identifier immediately followed
  by `:` at the top level of a text, where only the format prefix `fval1:` is
  recognized, such as `fval2:` or `fval:`. _prefix_ is as written, colon
  included. Located at the identifier.
* <code>Cannot use <i>what</i> after an indexed entry; indexed entries come last
  in an array literal.</code> -- An element, a spread, or a run of holes after
  an [indexed entry](./expressions.md#expressions) in an array literal, as in
  `[0: 1, 2]`. _what_ is `an element`, `a spread`, or `a run of holes`. An
  optional element is a spread of an array which holds its operand's value or is
  empty (see [forms of `void`](./desugaring.md#forms-of-void)), so `[0: 1, ?x]`
  is about `a spread`, where `[0: 1, x]` is about `an element`. Located at its
  start.
* ``An indexed entry's index must be an `int` literal or in parentheses.``
  -- An [indexed entry](./expressions.md#expressions) whose index is anything
  else: another literal (`[@a: 1]`, `[1.5: 1]`), or an expression written
  without parentheses (`[x: 1]`, `[n + 1: 2]`). Located at the index, or, for
  an expression, at the `:` after it.
* ``An indexed entry's index must not be negative; got `<index>`.`` -- An
  [indexed entry](./expressions.md#expressions) whose index is a negative `int`
  literal, as in `[-1: 1]` and `[(-1): 1]`. A computed one is the runtime error
  of arrays' `.with()` instead. Located at the index.
* ``Cannot use the format prefix `<prefix>` in an expression.`` -- An
  identifier immediately followed by `:` at the start of an expression, where
  a literal takes no format prefix (recognized or not). _prefix_ is as
  written, colon included. Located at the identifier.
* ``Invalid escape: `\<char>`.`` -- A backslash followed by a character that is
  not one of the recognized escapes, such as `\q`. _char_ is the whole
  character (`\😀`), shown as [quoting in messages](#quoting-in-messages)
  states, so that a tab after the backslash is ``Invalid escape:
  `\\u{9}`.``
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
  <i>N</i></code> is a literal which is not an `int`, or is negative, or is zero
  with no parentheses around it. Located at the start of _N_.
* <code>Invalid base64 payload: <i>reason</i></code> -- The base64 digits of a
  `blob` or `hash` value, taken together across whitespace and comments, which
  are not valid unpadded, canonical base64url. Located at the first digit. The
  checks run in this order, and the first that fails is the reason reported:
  * `` `<char>` is a standard base64 character; base64url uses `-` and `_`. ``
    -- the payload contains `+` or `/`; _char_ is the first of them.
  * `Padding is not allowed.` -- the payload contains `=`.
  * `Invalid base64url length.` -- the digits number 1 more than a multiple of
    4.
  * `Non-canonical base64url: leftover bits are not zero.`

  Any other character among the digits, but whitespace and comments, is an
  error where it is read, before the digits are taken together: an `Unexpected
  character`, as `😀` is in `#base64[AAAA😀]`, or an `Unexpected token`, as `,`
  is in `#base64[AQ,ID]`. So the digits are all ASCII, and their count is their
  length in code points.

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
the root: ` for the root itself. Inside the value of a `Literal`, the fields are
the keys of a record, the `payload` of a pickle, and the `args` and the
`keywords` of a message (`` At `body.value.keywords.k[0]`: ``). A key is quoted
there [as a string](#quoting-in-messages). A host reports the error as it does a
syntax error, at the source the value was read from (see the [`flan`
manual](../tools/flan.md)).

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
  expression must be (a `Program` stands only at the root, a `VoidGuard` only as
  a `Function`'s `resultGuard`, and an `OptionalGuard` only as that or as a
  `GuardCheck`'s `guard`); also
  ``Expected an expression or a `VarSet`; ...`` for a block's statement,
  ``Expected a `VarDef`; ...`` for one of its `vars`, ``Expected a `VarRef`;
  ...`` for an `Arg`'s, a `VarDef`'s, a `ClassVar`'s, or an `OptionalGuard`'s
  `guard`, ``Expected a `VarRef`, an `OptionalGuard`, or a `VoidGuard`; ...``
  for a `Function`'s `resultGuard`, ``Expected a `VarRef` or an `OptionalGuard`;
  ...`` for a `GuardCheck`'s `guard`, and ``Expected an `Import`; ...`` for one
  of a program's `imports`.
* ``Expected a `Program`; got a `<type>`.`` -- a root which is not a
  `Program`, where a program to run must be one (a bare `Block`, say).
* ``Expected a `Function` with an `id`; got one without.`` -- one of a block's
  `funcs`, or of a class's helper functions, with no `id`.
* ``Expected a `Function` with a `name`; got one without.`` -- one of a class's
  methods with no `name`.
* ``Expected a `Class` with an `id`; got one without.`` -- likewise, a `Class`
  among a block's `funcs` (a class statement) with no `id`.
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
  `source` (or, for a `string` which is not a source, ``an import source,
  `<scheme>:<path>`; got `<string>`.``), and a non-empty array of binding
  records `{ key, id }` for its `bindings` (which a namespace import, one with
  a `symbol` `namespace`, may leave out); a span record, a `string` for its
  `path`, and a non-negative `int` for its `start` and `length`.
* `` `<field>` too large: more than 9007199254740991. `` -- a span's `start`
  or `length` past 2^53 - 1 (see [spans](./ast/spans.md)), located at the
  field.
* ``Cannot declare `<name>` twice.`` -- two of a block's `imports`' names
  (a namespace import's name among them), `vars`, and `funcs` with one
  name, two of an `Import`'s `bindings` with one `id`, or two of a
  function's arguments; located at the second. Names which the nodes of an array
  declare are compared once all of those nodes are read, so what is wrong with
  any one of them comes first.
* A record in a `Program`'s `project` which is not of the form which the
  [declaration of a project](./imports.md#declaring-a-project) has, or a
  `project` in a program which cannot declare one, with the message the syntax
  error for the same program's text has (see [imports](./imports.md#errors));
  located at the `project`. The same goes for `moduleExports` in a program which
  cannot export modules.
* ``Cannot export the module `<name>` twice.`` -- two of a `Program`'s
  `moduleExports` with one `name`; located at the second.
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
* A stated result which is not used (see [ASTs from data](./ast/from-data.md)),
  with the message the syntax error for the same program's text has (``Cannot
  use a `=>` statement in an `if` whose value is not used.`` and the rest, in
  [blocks](./blocks.md#errors)); located at the `Block`'s `result`, or at
  the `Call` of `break`.
* A rule of a `Class` broken (see [classes](./classes.md#errors)), with the
  message the syntax error for the same class's text has; located at the
  node the syntax error is located at (a `VarSet`, a `VarRef`, a member's
  `Function`, the `Class` itself), or the nearest one with a path.
* ``Cannot declare `<name>` twice.`` -- also two of a `Class`'s instance
  variables and helper functions of one name.
* ``Cannot use `<name>` in its own declaration.`` -- a `VarRef` or a
  `VarSet` of a `VarDef`'s `id` in its `guard` or `expr`, which no binding
  inside the `expr` hides, as the syntax error for the same declaration's text
  (see [declarations](./declarations.md#errors)); located at the `VarRef` or
  `VarSet`.
* ``Cannot give a result in this function.`` and ``Cannot return a value from
  this function.`` -- a `Function` whose `resultGuard` is a `VoidGuard` with a
  non-block `expr` or a `Block` `result`, or with a `return` with an argument
  (see [`FunctionAst`](./ast/FunctionAst.md)); located at the offending
  expression or call. A `Class`'s `instanceConstructor` and `staticConstructor`
  are held to the same, with the messages for a class's text (see
  [`ClassAst`](./ast/ClassAst.md)).
* ``Cannot use `<word>` outside a loop.`` and ``Cannot use `<word>` here:
  no loop encloses it in this function.`` -- a reference to a loop's
  breaker which no loop makes, or which only a loop outside its `Function`
  makes, as an unnamed `break` or `continue` there would be in text (the hint
  about a `block` included); located at the reference.
* ``Cannot use the breaker of a `<word>` except to call its `break`.`` and
  ``Cannot use `return` here: no block which it ends encloses it in this
  function.`` -- a reference to the breaker of a `break`, a `continue`, or a
  `return` which no text would be parsed to (see [ASTs from
  data](./ast/from-data.md)); located at the reference.
* ``Cannot declare an emit function except as the first argument of a top-level
  program's function.`` and ``A top-level program's function has one or two
  arguments, each `@required` with no `guard`, no `resultGuard`, and a `Block`
  as its `expr`.`` -- an `Arg` whose `id` is the [`VarId`](./ast/VarIdAst.md) of
  the `role` `@emit`, where it may not be, or of a `Function` which no top-level
  program would be parsed to; located at the `Arg`, or at the `Function`.

## JSON syntax errors

Text read as [JSON or JSONC](../formats/json.md), or as
[FVJ1](../formats/fvj1.md) (which is JSON), is mostly subject to JSON syntax
errors, reported with the messages above: <code>Expected <i>what</i>.</code> and
`` Unexpected token `<token>`; expected
<what>. `` with JSON's tokens (`{`, `}`, `[`, `]`, `,`, `:`, strings, numbers,
and the words `true`, `false`, and `null`), `` Unexpected word: `<word>`. ``
for any other word, `` Invalid number: `<token>`. `` for a number-like token
outside JSON's number grammar, `` Invalid escape: `\<char>`. `` for an escape
JSON does not have, `Unterminated string.`, `Expected a value; found none.` for
a text with no value where one is required, and
`` Unexpected character: `<char>`. ``. Whitespace between tokens is JSON's only
(space, tab, newline, carriage return); in JSON and FVJ1 a `/` outside a string
is an unexpected character, while in JSONC it begins a comment, and a block
comment that never ends is `Unterminated block comment.`, located at its start.

The messages particular to JSON, each located at the start of the offending
token (a key's location is that of the key):

* `` Number out of range: `<token>`. `` -- A number literal too large in
  magnitude for a double. (An FVAL1 float literal out of a double's range has
  the same message; see
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax).)
* `` Invalid `\u` escape; four hex digits must follow. `` -- A `\u` not
  followed by four hex digits. Located at the backslash.
* `Control character in a string must be escaped.` -- A character below U+0020
  inside a string, unescaped. Located at the character.
* `` Duplicate key: `<key>`. `` -- An object naming one key twice, _key_ shown
  as [quoting in messages](#quoting-in-messages) states. Located at the second
  occurrence. (A record literal in FVAL1 has the same message,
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
  * `Invalid base64url padding.`, `Invalid base64url length.`, `` Invalid
    base64url character: `<char>`. `` (_char_ being the first outside the
    alphabet), and `Non-canonical base64url: leftover bits are not zero.` -- a
    base64url state which breaks the rules of [FVJ1
    reading](../formats/fvj1.md#reading), reported for the first it breaks, in
    this order.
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
[inherits](./ast/spans.md). That is so of an error in the program of a
[vat](./vats.md) which the host's own program makes, even if the path is that of
a source which the host has. As much of that as the span has is given: with no
path to give, nor any inherited, the location begins `@`; with no length (or a
length of `0`), it is the start alone
(<code><i>path</i>:<i>line</i>:<i>column</i></code>, or
<code><i>path</i>@<i>start</i></code>); with no start, it is _path_. With no
span at all (an AST built without them), the message is _message_ alone.

The location is the extent of the innermost part of the program being evaluated
when the error arose, among those with a span (see [spans](./ast/spans.md)): the
call that failed, a getter call, method call, bracket form, or call, which spans
all of its text, its target included (so `it[0].length` is located at all of
`it[0].length`, and a failure of its `it[0]` at `it[0]` alone); for an operator,
the whole of it, from its first operand, or for a [prefix
operator](./operators.md#prefix-operators), from the operator, as in `!it[0]`;
an argument which produces `void`, that argument; an
[`if`](./blocks.md#if)'s test which produces `void` or a value other than a
`boolean`, all of it; a variable with no binding; or the expression of a
`const` declaration which produces `void`. A part of a program with no span of
its own is located by the nearest part around it which has one: the function it
is in, say, or the whole program where nothing nearer has one. So `[it[@x]]`,
`it.hash(it[@x])`, `intrinsics.iota().name ?? it[@x]`, and `const x = it[@x]`
against `[1]` each report ``Index must be an `Int`; got a value of class
`Symbol`.`` located at `it[@x]`: `(program):1:2-7`, `(program):1:9-14`,
`(program):1:27-32`, and `(program):1:11-16`.

An error which a built-in method or function finds, such as an argument which it
does not take, is located at the whole of the call, and not at the argument (its
stack [begins in the built-in](./try-and-throw.md#frames-of-what-is-built-in)).
The message says which argument it is, by number, in the callee's own terms:
``Argument 1 of `.hash()` must be …``. The number is among the arguments which
the callee is given. So an optional argument which produces `void` is not
counted, and each element of a spread is: `{}.with(?void, 1, 2)` reports its
argument 1, which is the `1`, at the whole call.

The same is so of each form which is defined as a call of a built-in method:

* An operator or a slice: `[1][2..1]` and `1 as 7` each report their error at
  the whole form.
* A [template](./templates.md), whose message says which hole it is about, by
  number from 1, where nothing else in it does: ``Template hole 2: directive
  `quote` needs a `String` or a `Char`; …``.
* An [array](./ast/from-text.md#arrays) or
  [record](./ast/from-text.md#records) literal with an expression in it, which
  is one call or several, each with the span of a stretch of the literal's text.
  So `{ a: 1, (2): 3 }`, which is one call of `.record()`, reports its argument
  3 at the whole literal; and `{ ...r, (2): 3 }`, where the call of `.record()`
  is the piece after the spread, reports its argument 1 at `(2): 3`. A spread's
  conversion is a call with the span of the spread's operand, and so an operand
  which does not convert is located at itself.

The one runtime error that is about a name rather than an operation is an
unbound variable:

* ``Unbound variable: `<reference>`.`` -- A variable with no binding in scope:
  no [declaration](./declarations.md#const-declarations) of the name in a
  statement before the one it is in (or [function
  statement](./functions.md#function-statements) in the run it is in), and none
  in the environment, nor an import (the [command-line
  prelude](./imports.md#the-command-line-prelude)'s included, if
  the program has it). (`fvi` finds this before evaluating anything and reports
  it as a usage error instead, located where the variable first appears.)
  _reference_ is the variable's name, as a string literal if it is not an
  identifier or is a reserved word (see [quoting in
  messages](#quoting-in-messages)). For a few names, the message adds, before its
  period, what to do instead: for `core`, ``; import what is used from a
  `core:` source, such as `import { json } from core:dataFormats` ``;
  for `globals`, ``; use `args`, `argv`, or `env`, as the vat grants them
  ``; for `iota`, ``; make an `iota` with `intrinsics.iota()` ``; and for
  `exit`, ``; use the vat's own, `intrinsics.exit` ``. A name the vat grants,
  such as `stdout`, is never unbound (see [the
  grant](./grant.md#the-grant)).
  Its problem is `core.problem.UnboundVariable@1 { reference :: String,
  span :: ?Span }`. A program can catch it where it arises as the program
  runs (from an AST made otherwise than by parsing); one found before the
  program runs is not catchable by the program. One which
  [`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make)
  finds in the program it is given is an error of that call, which the making
  program can catch, with the variable's span in the given program as `span`.

Four runtime errors are found when a program is prepared, before any of it is
evaluated (and so are those of [a project's
modules](./imports.md#errors-of-a-projects-modules)): an
[import](./imports.md#imports) of what is not there, or a
[guard](./guards.md#names-in-a-guard) naming a `let` variable. Each is located
at the import (or at the reference, for a namespace import's binding or a guard
name), and `fvi` and `flan` report them as they report an unbound variable,
before reading any input:

* ``Cannot import from `<source>`: no such source.`` -- An import from a source
  which the context the program is prepared in does not offer (see [import
  sources](./imports.md)): one no context has, or one this one
  leaves out, such as `cap:` in a system Flan module.
* ``Cannot import `<name>` from `<source>`: it has no `<name>`.`` -- An
  import of a name its source does not bind. _name_ is the source's
  binding's name, as the import writes it before any renaming.
* ``Cannot import `<reference>`: `<source>` has no `<name>`.`` -- A
  reference to a namespace import's binding of a name its source does not
  bind, _reference_ being <code><i>namespace</i>.<i>name</i></code> (see
  [quoting in messages](#quoting-in-messages)). Located at the first such
  reference.
* ``Cannot use `<reference>` as a guard: it is a `let` variable.`` -- A
  [guard](./guards.md#names-in-a-guard) whose name refers to a mutable
  [`let`](./declarations.md#let-declarations-and-assignments) variable (in a
  block, at the top level, or as a class's instance or static variable).
  _reference_ is as for an unbound variable.

Their problems are [`ImportNoSource`](#importnosource),
[`ImportNoName`](#importnoname),
[`ImportNoNamespaceName`](#importnonamespacename), and
[`MutableGuard`](#mutableguard). As with an unbound variable, one which
[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make)
finds in the program it is given is an error of that call, which the making
program can catch, with the import's (or the reference's) span in the given
program as `span`. So are all of these, a project's modules' included, where a
vat's [loader](../../src/flan-system/skeletons/core/base/Loader.flan#errors) finds
them.

An AST made otherwise than by parsing (see [Flan AST types](./ast/README.md)) may
hold an assignment the parser would reject, which fails when it is
evaluated:

* ``Cannot assign to `<reference>`: it is not a `let` variable.`` -- A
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

* The messages of a
  [stream](../../src/flan-system/skeletons/core/base/OutputStream.flan)'s
  methods and a [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan)'s `write`:
  `Cannot print a string with an unpaired surrogate.` (`printStr`); for a print
  or write which fails where the output goes, `` Cannot write to `<stream>`:
  <code>. `` (or <code>Cannot write: <i>code</i>.</code> for a stream with no
  name), where _code_ is the host's error code alone, such as `ENOSPC`, and is
  left out, with the colon, if the host gives none (see [writes which
  fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail));
  likewise, for a close which fails, `` Cannot close `<stream>`: <code>. ``;
  for their [keyword arguments](./functions.md#keyword-arguments), besides the
  runtime's `` Method `.write()` does not take the keyword argument
  `<key>`. `` for one
  they do not take (`format` included, since the format is the one whose `write`
  is called, and an unknown format is not a getter of `core:dataFormats`), ``
  Keyword argument `<key>` must be <expected>; got a value of class `<class>`.
  `` (_expected_ is a class with its article, ``a `Boolean` ``, or two joined by
  "or"), `` Unknown print layout: `<name>`. ``, `` Cannot use the keyword
  argument `<key>` with the format `<format>`. `` (`layout` or `indent` with
  `fvj1`, which has no layout; `prefixed` with a format which has no prefix), ``
  Keyword argument `indent` must be an integer from 1 through 16; got <n>. ``,
  and `` Cannot use the keyword argument `indent` with `layout: @compact`. ``
  (the compact layout has no indentation); and for the [style keyword
  arguments](../../src/flan-system/skeletons/core/dataFormats.flan#the-style-keyword-arguments),
  `` Unknown width: `<name>`. ``; and, checked as the value is printed (and so
  worded as the print options they are, which is also how they read for `fvi`'s
  own results), `` Print option `width` must be an integer from 50 through
  10000, or `@none`; got <width>. ``, `` Print option `palette` must be a
  palette record: <problem> `` and `` Print option `style` must be a style
  record: <problem> `` (_problem_ is what is wrong with the record; for a color
  which is not one color, such as a record giving one per depth, `` Invalid
  color: must be one color, as a string; got a value of class `<class>`. ``),
  and `` Cannot use a `border` palette entry without a print option `width` of a
  number of columns. `` A first argument of `write` which is not an output
  stream is `` Argument 1 of `.write()` must be an `OutputStream`; got a value
  of class `<class>`. `` A value which the format cannot write is that format's
  encoding error, below, located at the method call. Each of these has a
  problem, listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* The messages of a [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan)'s `reader` and
  `readToEnd` and an [input
  stream](../../src/flan-system/skeletons/core/base/InputStream.flan)'s methods:
  for a first argument of `readToEnd` which is not an `InputStream`, `` Argument
  1 of `.readToEnd()` must be an `InputStream`; got a value of class `<class>`.
  ``; for a first argument of `reader` which is not a `RewindableInputStream`,
  `` Argument 1 of `.reader()` must be a `RewindableInputStream`; got a value of
  class `<class>`. ``, or [`StreamNotRewindable`](#streamnotrewindable) for a
  plain `InputStream`; for the keyword argument `split` of
  [`string.reader`](../../src/flan-system/skeletons/core/base/StringFormat.flan#reader),
  besides the runtime's `` Method `.reader()` does not take the keyword
  argument `<key>`.
  `` (or `.readToEnd()`) for one it does not take (`format` included, since the
  format is the one whose method is called, and `split` for any format but
  `string`), `` Keyword argument `<key>` must be <expected>; got a value of
  class `<class>`. `` and `` Unknown read split: `<name>`. ``; and for a read
  which the stream's source of bytes fails, as a host's input does with an I/O
  error, `` Cannot read from `<stream>`: <code>. `` (or <code>Cannot read:
  <i>code</i>.</code> for a stream with no name), where _code_ is as for a
  write, as it is for a close which fails, `` Cannot close `<stream>`: <code>.
  `` Each is located at the method call. Input which
  `.readToEnd()` or a reader's `.read()` cannot read in its format is the
  format's syntax error, located in the input as a whole and named by its
  source, as `(stdin):2:5:` (see [mixing
  reads](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mixing-reads)).
  Each runtime error here has a problem, listed under [the problems of options
  and I/O](#the-problems-of-options-and-io), and a syntax error has the problem
  `NotWellFormed` (see [syntax errors](#syntax-errors)).
* The messages of a [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan)'s `parse`: for
  a first argument which is neither a `string` nor a `blob`, `` Argument 1 of
  `.parse()` must be a `String` or a `Blob`; got a value of class `<class>`. ``;
  for a keyword argument `path` which is not a `string`, `` Keyword argument
  `path` must be a `String`; got a value of class `<class>`. ``; and besides the
  runtime's `` Method `.parse()` does not take the keyword argument
  `<key>`. `` for any
  other keyword. Each is located at the method call. Text
  which `parse` cannot parse in its format, a `blob` which is not well-formed
  UTF-8, and text holding no value or more than one, are the format's syntax
  errors, located in the text and named by the `path` keyword argument (`(text)`
  without it), as `(text):1:3:` (see [parsing
  text](../../src/flan-system/skeletons/core/dataFormats.flan#parsing-text)).
* The messages of the [file
  system](../../src/flan-system/skeletons/core/base/FileSystem.flan)'s methods:
  <code>Cannot open file: <i>code</i>.</code> for a file which cannot be opened,
  with the host's error code alone, such as `ENOENT` (or `Cannot open file.` if
  the host gives none); <code>Cannot get file status: <i>code</i>.</code> (or
  `Cannot get file status.`) likewise, for a path of which `stat` cannot tell
  what is there, or at which `subDirectory` finds no directory; and for the
  keyword arguments `append` of `openWrite` and `followLinks` of `subDirectory`,
  besides the runtime's `` Method `.<name>()` does not take the keyword argument
  `<key>`. `` for any other, `` Keyword argument `<key>` must be a `Boolean`;
  got a value of class `<class>`. `` Each is located at the method call. Each
  has a problem, listed under [the problems of options and
  I/O](#the-problems-of-options-and-io).
* For the keyword argument `from` of the search methods of the array-like
  types (`locate` and its kin), `` Keyword argument `from` must be an `Int`;
  got a value of class `<class>`. `` and, for a negative one, `` Keyword
  argument `from` must not be negative; got `<value>`. `` Each is located
  at the method call.

The entries of the catalog, one for each problem in the order of their names,
are made from the code when the manual is built as a site, and are on [this page
on the
site](https://commonfabric-offcuts.github.io/flan/flan/errors.html#runtime-error-catalog).
The code is `ProblemCatalog`, which has each problem's tag, fields, and
messages, and `ProblemDocs`, which has its description, both in
`src/flan-js/error/export/`.

### Errors as values

The runtime errors of [`try` and
`throw`](./try-and-throw.md#errors-as-values-try-and-throw) are a `throw`
of something which is not an `Error` or a pickle
([`ThrowWrongValue`](#throwwrongvalue)), a braced `throw`'s keyword
argument of the wrong kind ([`ThrowCauseNotError`](#throwcausenoterror),
[`ThrowStackNotArray`](#throwstacknotarray),
[`ThrowStackNotWellFormed`](#throwstacknotwellformed)), or of a keyword it
does not take ([`ThrowKeywordUnknown`](#throwkeywordunknown)), each of which
[ends the run](#errors-which-end-the-run); and a problem whose expression, other
than the word `void` itself, produces `void` ([`VoidUsed`](#voidused): ``Cannot
use an expression which produces `void` as the problem of a `throw`.``, located
at the problem).

An uncaught `Error` itself is reported as a runtime error is, at the span of
its stack's first frame which is not [built
in](./try-and-throw.md#frames-of-what-is-built-in) (with no location if there is
none), and with
its problem's message: the catalog's for a system problem (an entry above
which names its problem) and the compact `debug` form of any other pickle
(`#my.Oops@1{x:1}`), and of a system problem whose facts the catalog cannot
make its message from (see [a problem's
facts](../../src/flan-system/skeletons/core/errors.flan#a-problems-facts)).

**What can be caught**: every `Error` a `throw` throws, and the system's errors
converted to problems, which are the entries above that name their problem
(`Its problem is …`), or which [the problems of options and
I/O](#the-problems-of-options-and-io) list, except those [which end the
run](#errors-which-end-the-run): the errors of values and calls, such as
indexing, keys, slices, method and function arguments and their counts, keyword
arguments, `void` where a value is needed, getters and methods a value lacks,
unbound and non-variable names, and finished breakers; the errors of arithmetic
(operands of different classes, division by zero, a negative exponent, a sum or
difference which is not a code point), of comparison (values of different types,
`quant`s of different units), of conversion and coercion (`as`, and spreads),
and of templates' holes; the errors of options, of streams and files, of the
data formats' writing (the encoding errors below), and of hashing; and a syntax
error which a call raises as the program runs, as a data format's `parse` or
`read` does (the problem `NotWellFormed`, see [syntax errors](#syntax-errors)).
The errors which end the run pass through every `catch`, by design (see [errors
which end the run](#errors-which-end-the-run)), as do a program's own syntax and
AST errors, and the errors found when a program is prepared (an unbound variable
`fvi` finds first, an import of what is not there), which arise before it runs.
Those found in a program a vat is made of are errors of the
[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) call,
which the making program can catch.

A problem's name for why something failed, and the direction for errors no
`catch` in a vat can catch (below), follow E's [broken
references](http://www.erights.org/javadoc/org/erights/e/elib/ref/Ref.html): in
E, a reference which breaks (when its vat fails, say) carries a *problem* saying
why (`Ref.optProblem()`), and `whenBroken` reactors elsewhere observe it.

**A system problem's payload** is a record of the facts its message is made
from, each a Flan value by what it is: a name (of a type, a class, a method, a
function, a key, an object, or a breaker), or a word from a small fixed set,
is a `symbol`; a count, an index, a position, or a bound is an `int`; words or
a phrase the message reads as is (what an argument must be, say), and a
variable's name as the message shows it, are a `string`; a list of names is an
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
`firstClassName` and `secondClassName` (two values' classes,
in order), and a data format's, `formatName` (`formatName: @fval1`). A
field for something which exists only as a name is named for the thing
itself: a pickle's or a hash's `tag`, a `quant`'s `unit`, a `key`, a hash
`algorithm`. A host's error code is a `symbol`, `code`. The problems about
one argument of a call share their first fields,
`{ callee, name, index, ... }`: `callee` is `@method` for a method call and
`@function` for a call of a built-in function (whose messages word the call
as `` `<name>()` `` rather than `` `.<name>()` ``), `name` is the method's or
function's name, and `index` the argument's position, counting from 1.

### Errors which end the run

Four kinds of error **end the run**: an error which says a value or text is
past one of the implementation's [limits](../limits.md), the use of an object,
or of a user-defined class, before it is [ready](./initialization.md#readiness),
a use of a class's variable [before it is
assigned](./initialization.md#uses-before-assignment), and a `throw` of what
cannot be thrown. Once one is raised, the run ends at once, running as little of
the program as possible: no `Error` is made of it, no `catch` catches it, and no
`finally` runs on its way out. The error is reported as any other runtime error
is. In a vat which a program made, it ends the vat instead, and the vat which
called it can catch that, as a [`VatEnded`](./vats.md#errors) error whose cause
is an `Error` of the problem.

What is past a stated limit is outside what is promised, and so is a failure of
the engine (below). If a program could catch either, its behavior could depend
on one implementation's limits, and so diverge from the specified behavior.
Since no code in a vat can catch one, the vat in which it happens never observes
that divergence (see [determinism](./vats.md#determinism)). The runtime errors
past the limits are those of the problems [`IntTooLarge`](#inttoolarge),
[`TextTooLong`](#texttoolong), [`ArrayTooLong`](#arraytoolong),
[`BlobTooLong`](#blobtoolong), [`ComparedTooDeep`](#comparedtoodeep),
[`WrittenTooDeep`](#writtentoodeep), and [`WrittenTooLong`](#writtentoolong),
each with the field `max`, the limit, an `int`.

An object which is not ready may outlive the construction which failed to
finish it, and code which is given an object should not have to check for that.
So a use of it is the problem [`ObjectNotReady`](#objectnotready), which ends
the run. So does a read of a class's variable which the class's initialization
hasn't assigned yet, or an assignment of it by other code, the problem
[`VariableNotAssigned`](#variablenotassigned).

A `throw` whose value, or keyword argument, is not what a `throw` takes is a
mistake in the program's text, and not a condition which it could handle. If it
made an `Error`, a `catch` could mistake that for the one which was meant. So
the problems [`ThrowWrongValue`](#throwwrongvalue),
[`ThrowCauseNotError`](#throwcausenoterror),
[`ThrowStackNotArray`](#throwstacknotarray),
[`ThrowStackNotWellFormed`](#throwstacknotwellformed), and
[`ThrowKeywordUnknown`](#throwkeywordunknown) end the run instead. In a vat a
program made, such a `throw` ends the vat, and its controller sees `VatEnded`,
whose cause is an `Error` of that problem.

The syntax errors past the limits end the run the same way, when a data
format a program calls raises one: `` `int` too large ``, `Array too long`,
`Nesting too deep`, `Payload too long`, and `Token too long` (see [general
and token errors](#general-and-token-errors)). So does a failure of the
engine, such as running out of stack: the problem
[`EngineFailure`](#enginefailure).

The limits themselves are values a program can read, in
[`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)'s
`limits`.

### The problems of options and I/O

The errors of options (print options, `--tty`, and keyword arguments), of
streams and files, and of reading share some fields. The field `subject` states
which kind of options they are, as the message words it: `@print`
(`Print option`), `@keyword` (`Keyword argument`), or another name (`@tty`,
`The tty option`). Every failure of the host's with a file or a stream is the
one problem [`IoFailed`](#iofailed), whose field `operation` states what failed.

Its field `code` is the host's error code, a `symbol` (`@EIO`, `@ENOENT`). In
`flan` and `fvi`, that is the error's usual Unix name, such as those of POSIX's
[`<errno.h>`](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/errno.h.html),
which is the same one on every system. An error which they have no name for is
<code>ERRNO&#95;<i>n</i></code>, with the system's own number for it. There is
no `code` for an error which has neither.

The problems of this section are [`OptionWrongClass`](#optionwrongclass),
[`OptionWrongValue`](#optionwrongvalue),
[`OptionNotWellFormed`](#optionnotwellformed),
[`OptionNegative`](#optionnegative), [`OptionNotForFormat`](#optionnotforformat),
[`OptionExcluded`](#optionexcluded), [`OptionUnknown`](#optionunknown),
[`ColorUnknown`](#colorunknown), [`WidthUnknown`](#widthunknown),
[`PrintFormatUnknown`](#printformatunknown),
[`PrintLayoutUnknown`](#printlayoutunknown),
[`ReadSplitUnknown`](#readsplitunknown),
[`BorderWithoutWidth`](#borderwithoutwidth),
[`UnpairedSurrogateNotPrintable`](#unpairedsurrogatenotprintable), and
[`IoFailed`](#iofailed).

A failure of the host's with a file or a stream, as a program runs, is an error
of the call which finds it, and a `catch` can catch it: none of these [ends the
run](#errors-which-end-the-run). One which no call raises, such as a failure to
close a file which the program left open, is reported by `flan` or `fvi` as it
ends (see [writes which
fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)
and [closes which
fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail)).
The one exception is a write to `stdout` or `stderr` which finds that the reader
has gone away. That is not an error, and it ends the run at once.

### The first of several encoding errors

The sections below have the errors of a value which a format cannot write. Where
there is more than one thing in the value which it cannot write, the error is of
the one which comes first in the value's text in that format. So:

* The tag of a pickle comes before its payload. That goes for each error which
  the sections below give for a tag, those about what payload it takes included.
* The entries of a record are in the order of their keys, and each key comes
  before its value.
* The arguments of a message come before its name in FVJ1, which has its parts in
  the order of their names there: `args`, `keywords`, `name`.
* A level past the [limit on nesting](../limits.md#nesting-depth) comes before
  all that is in it, such as the tag of a pickle, which is a level itself.

### FVAL1 encoding errors

Writing a value as FVAL1 is a runtime error for a value with a pickle tag
outside the [type tag syntax](./values.md#tags)
(<code>(<i>prefix</i>.)&#42;<i>name</i>@<i>version</i></code>): one with no
version, such as `widget` or `com.example.Draft`, or one which only the quoted
syntax can write; and for one with a hash tag outside the [tag
syntax](./values.md#tags)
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
  [identity-bearing
  object](./values.md#identity-bearing-objects), which is not
  data: _class_ is `Iota` or the class of an object. Its problem is
  `core.problem.ClassNotWritable@1 { formatName :: Symbol, className :: Symbol
  }`, with `formatName: @fval1`.

### FVJ1 encoding errors

Writing a value as [FVJ1](../formats/fvj1.md) is a runtime error for a value
with a tag or a string the format cannot carry, for a `char`, and for a `quant`
it has no form for. The message has a location only when it comes from a method
call:

* `` Cannot write the pickle tag `<tag>` as FVJ1. `` -- The tag is outside the
  [type tag syntax](./values.md#tags), as for FVAL1 above.
  The names of FVJ1's own forms (`hole`, `object`, `quote`), having no version,
  are errors this way. Its problem is `core.problem.TagNotWritable@1 {
  formatName :: Symbol, kind :: Symbol, tag :: Symbol }`, with `formatName:
  @fvj1` and `kind: @pickle`.
* `` Cannot write a value of class `<class>` as FVJ1. `` -- An [identity-bearing
  object](./values.md#identity-bearing-objects), as for FVAL1 above, or a
  `char`, which is data but has no form there. Its problem is
  `core.problem.ClassNotWritable@1 { formatName :: Symbol, className :: Symbol
  }`, with `formatName: @fvj1`.
* `Cannot write a string with a split surrogate pair as FVJ1.` -- A string in
  the value has a [split surrogate
  pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs),
  or a name does (a symbol, a record key, a message's name, or a keyword): its
  two halves would read back as the pair. Its problem is
  `core.problem.SplitSurrogatePairNotWritable@1 { formatName :: Symbol
  }`, with `formatName: @fvj1`.
* ``Cannot write a pickle tagged `<tag>` as FVJ1: the tag conflicts with
  an FVJ1 standard type.`` -- The tag is one of
  the standard types that stand for another type here (`BigInt@1`,
  `Bytes@1`, `Hash@1`, `SpecialNumber@1`, `Symbol@1`, and `Undefined@1`),
  which read back as a value of that type rather than as a pickle.
  Its problem is `core.problem.Fvj1TagIsStandardType@1 { tag }`.
* `` Cannot write a pickle tagged `<tag>` as FVJ1: <problem> `` -- The tag
  is one of the [standard pickle
  tags](./standard-pickle-tags.md), whose pickles FVJ1 writes
  as the tag's state, and the payload is not one the tag takes. _problem_
  is one of the [payload problems](#payload-problems).
  Its problem is `core.problem.Fvj1PayloadInvalid@1 { tag, detail }`,
  `detail` a string, the payload problem as the message reads it.
* `` Cannot write a pickle tagged `<tag>` as FVJ1: the tag is FVJ1's form of
  a `quant`, written `#quant(<unit>: <int>)`. `` -- The tag is FVJ1's tag of
  one of the [standard quant
  units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
  (`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1`), which
  reads back as a `quant` rather than as a pickle. _unit_ is the unit whose tag
  it is. Its problem is `core.problem.Fvj1TagIsQuantForm@1 { tag :: Symbol, unit
  :: Symbol }`.
* `` Cannot write the hash tag `<tag>` as FVJ1. `` -- A hash's algorithm tag
  outside the [tag syntax](./values.md#tags), as for FVAL1
  above. Its problem is `core.problem.TagNotWritable@1 { formatName :: Symbol,
  kind :: Symbol, tag :: Symbol }`, with `formatName: @fvj1` and `kind: @hash`.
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
tag](./standard-pickle-tags.md), as the FVJ1 encoding error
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
  have no JSON form: `Int` (JSON has only floats), `Undefined`, `Char`,
  `Symbol`, `Blob`, `Hash`, `Pickle`, `Iota`, and the classes of objects. Its
  problem is `core.problem.ClassNotWritable@1 { formatName :: Symbol, className
  :: Symbol }`, with `formatName: @json`.
* `` Cannot write the float `<text>` as JSON. `` -- The float is `nan`,
  `infinity`, or `-infinity`, which JSON has no number for.
  Its problem is `core.problem.JsonFloatNotWritable@1 { text :: String }`,
  `text` the float as Flan writes it.
* `Cannot write an array with holes as JSON.`
  Its problem is `core.problem.JsonHolesNotWritable@1 {}`.
* `Cannot write a string with a split surrogate pair as JSON.` -- A string in
  the value has a [split surrogate
  pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs),
  or a name does (a record key): its two halves would read back as the pair. Its
  problem is `core.problem.SplitSurrogatePairNotWritable@1 { formatName ::
  Symbol }`, with `formatName: @json`.

## In `fvi`

The `fvi` tool names each input (`(stdin)`, a file path, or <code>(value
#<i>N</i>)</code>) as the source path, and reports a language-level error on
stderr as one line, which begins with where the error is: for a syntax error in
the input, <code><i>source</i>:<i>line</i>:<i>column</i>: <i>message</i></code>;
and for a runtime error, <code><i>source</i>:
<i>program</i>:<i>line</i>:<i>column</i>-<i>endColumn</i>: <i>message</i></code>
(or <code>-<i>endLine</i>:<i>endColumn</i></code> for a part which crosses
lines; see [Runtime errors](#runtime-errors)), where _program_ is `(program)`,
or the program file's path, and the lines and columns are of the program's text
(with `--no-read`, there is no <code><i>source</i>: </code>). A program that
does not parse is a usage error, reported as
<code>(program):<i>line</i>:<i>column</i>: <i>message</i></code>, and one which
mentions a variable that nothing binds as
<code>(program):<i>line</i>:<i>column</i>-<i>endColumn</i>:
<i>message</i></code>, the variable's extent; in both, with the file's path in
place of `(program)` when the program is loaded from a file (`--load-from`), and
with no pointer to `--help`, which is for errors in the options. An input whose
read fails partway, as with an I/O error, is reported at the input, as
<code><i>source</i>: Cannot read: <i>code</i>.</code>, where _code_ is the
host's error code alone, such as `EIO`, and one which can't be closed once it is
read, as <code><i>source</i>: Cannot close: <i>code</i>.</code>; a file an
option names (`--load-from`, <code>--tty=@<i>path</i></code>) is reported the
same way, as that option's usage error (<code>fvi: --load-from: <i>path</i>:
Cannot read: <i>code</i>.</code>). A message which has a location does not begin
with `fvi:`. Only one which has none does, such as a usage error in the options
or a file that cannot be opened (<code>fvi: <i>path</i>: Cannot open file:
<i>code</i>.</code>, with the host's error code alone, such as `ENOENT`, or
`Cannot open file.` if the host gives none). See the [`fvi`
manual](../tools/fvi.md).
