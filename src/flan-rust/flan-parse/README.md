flan-parse
==========

Streaming lexer, iterative parser, and iterative static lexical-scope checker
for the Flan programming language, based on the JS implementation's
`StatementTokenizer`, `LineEndTokenizer`, `TemplateTokenizer`,
`DocCommentTokenizer`, `BaseValueParser`, `LanguageValueParser`,
`LanguageParser`, `FlanParser`, `ReservedWords`, `IgnoredResults`,
`MemberOrder`, `OwnDeclarationUses`, and `UnusedBindings`.

* `lexer`: wraps `flan_fval1::lexer::Lexer` with statement line mode, Flan's
  multi-character punctuation set, operand-sensitive `+`/`-` signs, single-line
  and multi-line template tokenization (including declared `$$+` hole markers,
  indentation stripping, `-` newline stripping, and parse-time backslash-escape
  validation), and doc comments.
* `parser` (split into `mod`, `stmt`, `expr`, `func`, `control`, and `literal`):
  parses programs in `ParseMode::Program`, `Eval`, and `Repl` modes into
  `flan_ast::Program` on an explicit heap frame stack (zero call-stack
  recursion), enforcing `flan_fval1::MAX_DEPTH` (512) on compound value
  literals, operator clusters, block-vs-record disambiguation, one-line keyword
  forms, `unused` declarations, functions, parameter lists, guards (`:: G`,
  `:: ?G`, `:: void`), `return`, named `block` / `breaker` / `break` /
  `continue`, `while`, `try` / `catch` / `finally`, `throw` (unbraced and
  braced), top-of-program named and namespace `import` declarations,
  `<namespace>.<key>` references, keyword/spread call arguments, message
  literals, `target(*message)`, array/record spreads, indexed array entries,
  record shorthand (`:name`, `:?name`), slice forms (`[a..b]`, `[a..!b]`, and
  open ends), template literals, and `=>` placement rules.
* `lower`: lowers the surface `flan_ast::Program` into the canonical
  `flan_ast::core_ast::CoreProgram` matching the JS parser's desugaring.
* `check` and `class_checks`: validate canonical `CoreProgram` / `CoreExpr`
  trees for loop/named-block breaks (`LoopBreaks`), ignored results,
  self-referencing initializers, unused bindings and imports, immutable guard
  names (`MutableGuard`), class member/super/constructor rules, and unbound
  variables before evaluation.

## References

* `docs/flan/grammar.md`: Flan grammar and reserved words.
* `docs/flan/operators.md`: operator clusters and precedence.
* `docs/flan/declarations.md`, `blocks.md`, `functions.md`, and
  `guards.md`: scoping, declarations, assignments, blocks, functions, and
  guards.
