flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods, and
tree-walking evaluator.

* `runtime_value`: `RuntimeValue` combining all 14 `flan-data-model` types with
  identity-bearing runtime objects (`Iota`, `Class`, `Intrinsics`,
  `OutputStream`), sparse runtime arrays, comparison semantics, and
  `debug`/FVAL1 rendering.
* `methods`: arithmetic, comparison, indexing, getters, and core everyday
  methods across data types and built-in objects.
* `eval`: `Session` and evaluator supporting `Program`, `Eval`, and persistent
  `Repl` modes, the universal prelude (`UniversalPrelude.CLASS_NAMES` +
  `intrinsics`), host grants (`stdout`, `stderr`, `args`, `argv`, `env`),
  lexical scopes, `const`/`let`/assignments, blocks (`=>` and `=> ?`),
  `if`/`else`, and an explicit evaluation depth bound (`MAX_EVAL_DEPTH`).

## References

* `docs/manual/flan/evaluation.md`: evaluation and `void` rules.
* `docs/manual/runtime/`: built-in classes, comparisons, `iota`, `intrinsics`,
  and streams.
* `docs/manual/formats/debug.md`: `debug` formatting of identity-bearing
  objects.
