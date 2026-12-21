flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods, and
iterative evaluator, based on the JS reference's `RuntimeValue`, `ClassObject`,
`MethodCaller`, `FabricIntrinsics`, `Evaluator`, `Translator`, and `FlanRepl`.

* `runtime_value`: `RuntimeValue` combining all 14 `flan-data-model` types with
  identity-bearing runtime objects (`Iota`, built-in `Class` and metaclass
  objects, `Intrinsics`, `OutputStream`), sparse runtime arrays, iterative drop
  and `debug`/FVAL1 rendering, and comparison semantics.
* `methods`: arithmetic (including ECMA-262 `Number::exponentiate` and
  `Math.round`), comparison, indexing, getters, and core built-in methods
  across data types and built-in objects.
* `eval`: `Session`, `HostGrants`, and iterative explicit-frame evaluator
  supporting `Program`, `Eval`, and persistent `Repl` modes (with `_`, implicit
  top-level `let`, staged declaration commits, and undo-log rollback on
  `ends_run` errors), the universal prelude, host grants, lexical scopes,
  `const`/`let`/assignments, blocks (`=>` and `=> ?`), and `if`/`else`.

## References

* `docs/manual/flan/evaluation.md`: evaluation and `void` rules.
* `docs/manual/runtime/`: built-in classes, comparisons, `iota`, `intrinsics`,
  and streams.
* `docs/manual/formats/debug.md`: `debug` formatting of identity-bearing
  objects.
