@this/flan-parse
================

Flan's parsing, into the AST of `@this/flan-ast`. `FlanParser` parses Flan text:
`parseTopLevelProgram()` for a top-level program, `parseProgram()` for a
program `flan` runs (a block without its braces), and `parseEvalProgram()` for
`flan --eval`'s text (one expression, or else a block), each giving a `Program`
of the program's imports and its body; and `parseExpression()` for one
expression and `parseBlock()` for a block without its braces, by the
private `LanguageParser`, which extends `LanguageValueParser` and builds every
node through its factory. The syntax is the method call (`.name(args)`, with
`name` an identifier or a string and each argument an expression) plus the forms
defined by rewriting into it, each a call of its method: the getter call
`a.name` is `a."get name"()`; `a[k]` is `a."op []"(k)`, its key read as the one
argument of that method call; `f(x)` is `f."op ()"(x)`, the method an object
which is a function has; and a prefix operator's form, such as `!a`, is a call
of the method `op` and the operator, `(a)."op !"()`, which the parser makes as
written out. The literals are read by `LanguageValueParser` (private), a
subclass of `@this/fval-syntax`'s `BaseValueParser` that admits every tag the
base reads but an unquoted instance tag that is a single identifier with no
version, and fills its hooks for what Flan admits beyond FVAL1: it reads the
expression at each value position (an element, a record value, a hole count)
where the base reads no literal value, and what is applied to a literal value
there, the part in a key or tag position, the `void` entry, and the spread
entry. It makes of an array, record, or instance literal with any of them the
calls of the intrinsics object's methods (and of arrays' or records' own
methods) it desugars to. A literal with none is a value, as the base makes it.
Its tokenizer is `StatementTokenizer` (private), `@this/fval-syntax`'s
`ValueTokenizer` with Flan's `...`, `?`, `??`, `=`, `=>`, and its comparison,
boolean, arithmetic, bitwise, and prefix operators (a `+` or `-` being a sign
where it is directly before a number and does not follow an operand), and a line
mode, in which a line break outside every delimiter and comment ends the text,
as it ends a statement of a top-level program or a block; the FVAL1 reader's
tokenizer has none of those. The coercion operator `as` is a word, which the
parser takes as a binary operator where one may follow an operand.

The nodes are values of the data model, and `BaseValueParser` tells the
literal values it reads from what a subclass hands it by whether a thing is a
value; so the hooks hand the base each node in a `NodeBox` (private), and
take it out of whatever the base hands back. Each node gets its span from
`SourceText` (private), which keeps the source's text for the parse alone
(passing a source of chunks through as the stream reads it) and turns a range
of the stream's UTF-16 positions into a span's start and length in code
points; the base gives the positions of a construction's items, which this
grammar asks for. The source's path goes in the root's span alone, and the
other nodes inherit it.

## References

* The manual's `docs/manual/flan/README.md`: the syntax of the programs and
  expressions this package parses.
* Smalltalk-80's binary and keyword messages, which make operators and access
  message sends to an object: the precedent for the transformations into
  method calls that this package's parser makes (see the manual's
  `docs/manual/flan/README.md`, "References", for the sources).
