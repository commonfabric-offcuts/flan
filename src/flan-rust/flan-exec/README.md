flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods, and
iterative evaluator. Its value classes, method dispatch, and evaluation rules
follow the JS reference's `BaseFabricValue`, `FabricClass`, `FabricObject`,
`FabricIota`, `FabricIntrinsics`, `FabricOutputStream`, `MethodCaller`,
`Evaluation`, `FlanRuntime`, `Translator`, the `*Exec` classes, `ReplSession`,
and `CommandLinePrelude`.

`flan-ast` holds an internal syntax tree (keeping operators and container
literals as variants) rather than the manual's interoperable pickle AST of
desugared calls; reading or writing serialized ASTs is not yet supported.

* `runtime_value`: `RuntimeValue` combining all 14 `flan-data-model` types with
  identity-bearing runtime objects (`Iota`, built-in `Class` and metaclass
  objects, `Intrinsics`, `OutputStream`), sparse runtime arrays, `StreamWriter`
  error propagation (`ReaderGone` / `StreamWriteFailed`), iterative drop and
  `debug`/FVAL1 rendering, and comparison semantics.
* `methods`: arithmetic (including correctly rounded `flan_util::float_pow` and
  ECMA-262 `Math.round`), comparison, indexing, getters, and core built-in
  methods (including identity-preserving changed copies on arrays and records).
* `eval`: `Session`, `HostGrants`, and iterative explicit-frame evaluator.

## Supported subset

This core slice supports data and computed literals (arrays, records, pickles),
operators, `const`/`let`/assignments, lexical blocks (`=>` and `=> ?`),
`if`/`else`, getters, indexing, core built-in methods on data values and
`intrinsics`/`stdout`/`stderr`, and `Program`, `Eval`, and persistent `Repl`
modes (with `_`, implicit top-level `let`, staged declaration commits, and
undo-log rollback on `ends_run` errors). Functions, loops, `try`/`catch`,
classes, imports, templates, message literals, and serialized AST input are
outside this slice.

## References

* `docs/manual/flan/evaluation.md`: evaluation and `void` rules.
* `docs/manual/limits.md`: comparison depth and same-value rules.
* `docs/manual/runtime/`: built-in classes, comparisons, `iota`, `intrinsics`,
  and streams.
* `docs/manual/formats/debug.md`: `debug` formatting of identity-bearing
  objects.
