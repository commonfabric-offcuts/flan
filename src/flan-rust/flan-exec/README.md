flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods,
lexical compiler, cycle-collecting session heap, and recursive evaluator. Its
value classes, method dispatch, lexical addressing, and evaluation rules follow
the JS reference's `BaseFabricValue`, `FabricClass`, `FabricObject`,
`FabricIota`, `FabricFunction`, `FabricIntrinsics`, `FabricOutputStream`,
`MethodCaller`, `Evaluation`, `FlanRuntime`, `LexicalScope`, `Translator`, the
`*Exec` classes (`FuncsExec`, etc.), `ReplSession`, and `CommandLinePrelude`.

`flan-parse` lowers parsed source to the canonical `flan_ast::core_ast`
(`CoreProgram` / `CoreExpr`), and `flan-exec` checks and compiles that
canonical AST directly. Reading serialized AST input files is not yet
supported.

* `source`: `SourceEntry` and `SourceStore`, retaining REPL entry sources so
  errors raised inside functions defined in earlier entries format with exact
  `line:column` locations.
* `heap`: flat-arena `SessionHeap` (`cells`, `funcs`, `breakers` with free lists
  and zero recursive `Drop`), `Copy` arena IDs (`CellId`, `FuncId`, `BreakerId`)
  and `Clone` handles (`FuncHandle`, `BreakerHandle`), iterative mark-and-sweep
  cycle collection with per-collection container deduplication, and
  cell-identity `CheckpointLog` undo on `ends_run` errors.
* `compile`: single-pass iterative compiler from `flan_ast::core_ast::CoreProgram`
  into a shared immutable `Rc<CodeUnit>` with indexed arenas, flat closure
  captures, sibling-block slot reuse, in-place `let` cell promotion, 3-pass
  `FuncsRun` / `DefRun` grouping, enclosing-scope guard resolution, and
  record-chain fusion (`RecordChain`).
* `site`: `Site`, which names a place in compiled code, so that the span of a
  call or an error is looked up only when it's needed.
* `vm`: the evaluator, which is recursive, with a method for each kind of
  expression and statement. The calls in progress are a `Vec<CallFrame>`
  (`MAX_CALL_DEPTH = 512`), and `Vm::held` has the values which the garbage
  collector couldn't see otherwise.
* `stack`: how much of the machine's stack evaluation has, and the thread which
  has enough of it.
* `session`: `Session`, `HostGrants`, `EvalError`, and REPL checkpoint commit
  and rollback.
* `runtime_value`: `RuntimeValue` combining all 14 `flan-data-model` types with
  identity-bearing runtime objects (`Iota`, all 41 built-in `Class` and
  metaclass objects, `Function`, `BuiltinFn`, `Breaker`, `Error`, `DataFormat`,
  `Intrinsics`, `OutputStream`), runtime messages, `StreamWriter` error
  propagation (`ReaderGone` / `StreamWriteFailed`), iterative drop and
  `debug`/FVAL1 rendering, and comparison semantics.
* `runtime_array`: `RuntimeArrayObject`, an array with an object among its
  elements, as a tree of pieces; and `ArrayView`, by which code looks at, and
  works on, an array of either kind.
* `builtins`: `core:base`, `core:dataFormats`, `core:errors`,
  `core:implementation`, `core:intrinsics` (shared standard intrinsics without
  `.iota()` or `.exit`), `core:tty` (with vat-local `overlayPalette` and
  `resolvePalette`), and naked `core:` namespace records, plus built-in
  functions (`locationOf`, `messageOf`, `modeOf`, `overlayPalette`,
  `resolvePalette`).
* `formats`: host `DataFormat` dispatch (`formats/mod.rs`) over pure iterative
  JSON/JSONC (`formats/json.rs`) and FVJ1 (`formats/fvj1.rs`) codecs
  (including `KeyPair@1` and `Unavailable@1` validation), `PrintFormat`
  options (`layout`, `indent`, `tty` via `flan-tty`), incremental write and
  output-bound early stopping, WTF-8 text/path preservation, and strict UTF-8
  `Blob` decoding.
* `methods`: arithmetic (including correctly rounded `flan_util::float_pow` and
  ECMA-262 `Math.round`), bitwise operators, `as` coercions, `instanceof`,
  comparison, indexing, slices (`op [..]`, `op [..!]`), getters, joins
  (`append`, `concat`),
  `Class.accepts`/`assertAccepts`, search and split methods (`startsWith`,
  `endsWith`, `startsWithSeq`, `endsWithSeq`, `locate`, `locateLast`,
  `locateSeq`, `locateLastSeq`, `split`), and identity-preserving changed copies
  on arrays and records.
* `higher_order`: which methods visit the elements of their receiver (`forEach`,
  `map`, `filter` on `Array` and `Record`; `forEach` and `map` on `String` and
  `Blob`), and the checks on what they're given and on what the functions given
  to them return. The visits themselves are in `vm`.
* `templates`: `intrinsics.interpolate` and template literal rendering (piece
  backslash-escape cooking, directives `quote`/`fval1`/`fvj1`/`json`/`jsonc`/
  `debug`, `minWidth`/`maxWidth` with WTF-8 grapheme/control-string-safe
  truncation, `array` formatting specs, and `TextTooLong` enforcement). `vm` calls
  the functions of `array: { map }`.

## Supported subset

This slice supports data and computed literals (arrays with spreads and indexed
entries, records with spreads and shorthand `:name`/`:?name`, pickles, message
literals `#.name(...)`, and single-line/multi-line templates),
arithmetic/bitwise/comparison/boolean/`??`/`?`/ternary/`as`/`instanceof`
operators, `const`/`let`/assignments (including declaration guards `:: G` /
`:: ?G`), lexical blocks (`=>` and `=> ?`), named blocks (`block <name>`,
`breaker <name>`, `break`), `while` loops (`break` / `continue`),
`try`/`catch`/`finally`, `throw` (unbraced and braced with `cause` and `stack`),
`Error` and `Breaker` runtime values, `intrinsics.exit`, `intrinsics.interpolate`,
`if`/`else`, functions (`fn` expressions and mutually recursive `fn` statement
runs, flat closures, optional/rest/keyword/keyword-rest/placeholder parameters,
call spreads and keyword arguments, argument and result guards `:: G` / `:: ?G`
/ `:: void`, and `return`), `target(*message)`, getters, indexing, slices,
collection search/split/higher-order methods, named and namespace `import`
declarations (`core:base`, `core:dataFormats`, `core:errors`,
`core:implementation`, `core:intrinsics`, `core:tty`, and naked `core:`),
`DataFormat` parsing and writing, and `Program`, `Eval`, and persistent `Repl`
modes (with `_`, implicit top-level `let`, persistent imports/namespaces,
earlier-entry source lookup, and cell-identity checkpoint rollback on
`ends_run` errors). `core:options`, `core:guards`, `flanCode.parse`, user
classes, doc comments, and serialized AST input are outside this slice.

## References

* `docs/flan/evaluation.md`, `functions.md`, `guards.md`, and
  `operators.md`: evaluation, functions, guards, operators, and `void` rules.
* `docs/development/implementation-notes.md`: lexical addressing, flat closures,
  `FuncsExec` runs, and guard evaluation order.
* `docs/limits.md`: comparison depth, and call depth.
* `docs/flan/comparing.md`: comparisons, and same-value rules; and
  `docs/flan/imports.md`.
* `src/flan-system/skeletons/core/`: the built-in classes, `iota`, the streams,
  and `intrinsics` among them; the data formats; and `core:implementation`.
* `src/flan-system/core/tty.flan`: `core:tty`.
* `docs/formats/`: `debug.md`, `json.md`, and `fvj1.md` (and
  `docs/flan/standard-pickle-tags.md`).
* JS reference sources: `src/flan-js/codec-json/`, `src/flan-js/codec-fvj1/`,
  `src/flan-js/standard-pickles/`, `src/flan-js/error/export/ProblemCatalog.js`,
  `src/flan-js/std-builtins/`, `src/flan-js/std-print/`,
  `src/flan-js/std-core/private/TemplateRenderer.js` (`TemplateRenderer`), and
  `src/flan-system/core/tty.flan`.
