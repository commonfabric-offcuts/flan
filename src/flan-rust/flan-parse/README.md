flan-parse
==========

Hand-written lexer, recursive-descent parser, and static lexical-scope checker
for the Flan programming language, aligned with `StatementTokenizer.js`,
`LanguageParser.js`, `FlanParser.js`, `OwnDeclarationUses.js`, and
`UnusedBindings.js`.

* `lexer`: tokenizes Flan source with byte offsets (computing 1-based line and
  column lazily on error), code-point `Span`s, newline-before flags for
  statement termination, operand-sensitive `+`/`-` number signs, and an
  `is_incomplete_input()` scanner for interactive continuation prompts.
* `parser`: parses programs in `ParseMode::Program`, `Eval`, and `Repl` modes
  into `flan_ast::Program`, enforcing operator clusters, block-vs-record
  disambiguation, one-line keyword forms, `unused` declarations, `=>` placement
  rules, and an explicit nesting depth bound (`MAX_PARSE_DEPTH`).
* `check`: validates lexical scoping, universal prelude redeclaration,
  self-referencing initializers, assignment targets, unused bindings, and
  unbound variables before evaluation.

## References

* `docs/manual/flan/grammar.md`: Flan grammar and reserved words.
* `docs/manual/flan/operators.md`: operator clusters and precedence.
* `docs/manual/flan/declarations.md` and `docs/manual/flan/blocks.md`: scoping,
  declarations, assignments, and blocks.
