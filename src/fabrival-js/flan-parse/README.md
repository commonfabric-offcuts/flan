@this/flan-parse
================

Flan's parsing, into the AST of `@this/flan-ast`. `FlanParser` parses Flan
text, `parseProgram()` for a statement list and `parseExpression()` for one
expression, by the private `LanguageParser`, which extends
`LanguageValueParser` and builds every node through its factory. The syntax
is the method call (`.name(args)`, with `name` an identifier or a string and
each argument an expression) plus the forms defined by rewriting into it,
each a call of its method: the getter call `a.name` is `a."get name"()`;
`a[k]` is `a."op []"(k)`, its key read as the one argument of that method
call; `f(x)` is `f."op ()"(x)`, the method an object which is a function
has; and a prefix operator's form, such as `!a`, is a call of the method
`op` and the operator, `(a)."op !"()`, which the parser makes as written
out. The literals are read by `LanguageValueParser` (private), a subclass of
`@this/fval-syntax`'s `BaseValueParser` that admits every tag the base reads
but an unquoted instance tag that is a single identifier with no version,
and fills its hooks for what Flan admits beyond FVAL1: it reads the
expression at each value position (an element, a record value, a hole count)
where the base reads no literal value, and what is applied to a literal
value there, the part in a key or tag position, the `void` entry, and the
spread entry, and makes a `Construction` of a literal with any of them. A
literal with none is a value, as the base makes it. Its tokenizer is
`StatementTokenizer` (private), `@this/fval-syntax`'s `ValueTokenizer` with
Flan's `...`, `??`, `=`, comparison operators, and prefix operators (a `+`
or `-` being one only where it is not directly before a number, whose sign
it is otherwise), and a line mode, in which a line break outside every
delimiter and comment ends the text, as it ends a statement of a list; the
FVAL1 reader's tokenizer has none of those.

## References

* The manual's `docs/manual/flan/README.md`: the expression syntax this
  package parses.
