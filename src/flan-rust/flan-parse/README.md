flan-parse
==========

Streaming lexer, iterative parser, and iterative static lexical-scope checker
for the Flan programming language, based on the JS reference's
`StatementTokenizer`, `LineEndTokenizer`, `TemplateTokenizer`,
`DocCommentTokenizer`, `BaseValueParser`, `LanguageValueParser`,
`LanguageParser`, `FlanParser`, `ReservedWords`, `IgnoredResults`,
`OwnDeclarationUses`, and `UnusedBindings`.

* `lexer`: wraps `flan_fval1::lexer::Lexer` with statement line mode, Flan's
  multi-character punctuation set, operand-sensitive `+`/`-` signs, template
  openers, and doc comments.
* `parser`: parses programs in `ParseMode::Program`, `Eval`, and `Repl` modes
  into `flan_ast::Program` on an explicit heap frame stack (zero call-stack
  recursion), enforcing `flan_fval1::MAX_DEPTH` (512) on compound value
  literals, operator clusters, block-vs-record disambiguation, one-line keyword
  forms, `unused` declarations, and `=>` placement rules.
* `check`: validates ignored results, self-referencing initializers, unused
  bindings, and unbound variables before evaluation.

## References

* `docs/manual/flan/grammar.md`: Flan grammar and reserved words.
* `docs/manual/flan/operators.md`: operator clusters and precedence.
* `docs/manual/flan/declarations.md` and `docs/manual/flan/blocks.md`: scoping,
  declarations, assignments, and blocks.
