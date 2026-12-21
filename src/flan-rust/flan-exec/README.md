flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods, and
iterative evaluator, based on the JS reference's `RuntimeValue`, `ClassObject`,
`MethodCaller`, `FabricIntrinsics`, `Evaluator`, `Translator`, and `FlanRepl`.

* `runtime_value`: `RuntimeValue` combining all 14 `flan-data-model` types with
  identity-bearing runtime objects (`Iota`, built-in `Class` and metaclass
  objects, `Function`, `Breaker`, `Error`, `DataFormat`, `Intrinsics`,
  `OutputStream`), sparse runtime arrays and records, iterative drop and
  `debug`/FVAL1 rendering, and comparison semantics.
* `builtins`: built-in `core:*` import sources (`core:base`,
  `core:dataFormats`, `core:errors`, `core:implementation`, `core:intrinsics`,
  `core:tty`, `core:`), `DataFormat.parse`/`.write`, `OutputStream.printStr`
  styling, `Error` stack validation, and template interpolation helpers.
* `methods`: arithmetic (including CORE-MATH `float_pow` and `Math.round`),
  comparison, indexing, slicing, getters, search/collection methods, and core
  built-in methods across data types and built-in objects.
* `eval`: `Session`, `HostGrants`, and iterative explicit-frame evaluator
  supporting `Program`, `Eval`, and persistent `Repl` modes (with `_`, implicit
  top-level `let`, staged declaration commits, and undo-log rollback on
  `ends_run` errors), the universal prelude, `stdout`/`stderr` grants, lexical
  scopes, `const`/`let`/compound assignments, functions (closures, mutual
  recursion, optional/rest/keyword arguments, guards), named `block`, `while`,
  `break`/`continue`/`return`, `try`/`catch`/`finally`/`throw`, templates,
  `import`, and `intrinsics.exit`. User classes, `core:options`/`core:guards`,
  `json`/`fvj1` data formats, serialized `fval1:` ASTs, `--debug-ast`, and
  `stdin`/`fileSystem`/`vats`/`terminal`/`debugger` grants remain deferred.

## References

* `docs/manual/flan/evaluation.md`: evaluation and `void` rules.
* `docs/manual/runtime/`: built-in classes, comparisons, `iota`, `intrinsics`,
  and streams.
* `docs/manual/formats/debug.md`: `debug` formatting of identity-bearing
  objects.
