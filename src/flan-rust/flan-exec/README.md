flan-exec
=========

Core Flan runtime values, universal prelude, host grants, built-in methods,
lexical compiler, cycle-collecting session heap, and recursive evaluator. Its
value classes, method dispatch, lexical addressing, and evaluation rules follow
the JS implementation's `BaseFabricValue`, `FabricClass`, `FabricObject`,
`FabricIota`, `FabricFunction`, `FabricIntrinsics`, `FabricOutputStream`,
`MethodCaller`, `Evaluation`, `FlanRuntime`, `LexicalScope`, `Translator`, the
`*Exec` classes (`FuncsExec`, etc.), `ReplSession`, and `CommandLinePrelude`.

`flan-parse` lowers parsed source to the canonical `flan_ast::core_ast`
(`CoreProgram` / `CoreExpr`), and `flan-exec` checks and compiles that canonical
AST directly. A program which is given as an AST, in FVAL1, is read into the
same form (by `ast_from_value`, in `flan-parse`).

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
  and rollback; and in `program_modules`, the loading of a program's own
  modules, whose texts the host gives by the traits `ProjectHost` and
  `ModuleTexts`.
* `runtime_value`: `RuntimeValue` combining all 15 `flan-data-model` types with
  identity-bearing runtime objects (among them `Iota`, all 42 built-in `Class`
  and metaclass objects, `Function`, `BuiltinFn`, `Breaker`, `Error`,
  `DataFormat`, `Intrinsics`, `OutputStream`), runtime messages, `StreamWriter`
  error propagation (`ReaderGone` / `IoFailed`), iterative drop and
  `debug`/FVAL1 rendering, and comparison semantics.
* `runtime_array`: `RuntimeArrayObject`, an array with an object among its
  elements, as a tree of pieces; and `ArrayView`, by which code looks at, and
  works on, an array of either kind.
* `builtins`: `core:base`, `core:dataFormats`, `core:errors`,
  `core:guards`, `core:implementation`, `core:intrinsics` (shared standard
  intrinsics without `.iota()` or `.exit`), `core:tty` (its built-in members, to
  which `system_modules` adds those written in Flan), and naked `core:`
  namespace records, plus built-in functions (`locationOf`, `messageOf`,
  `modeOf`, and the constructors of `core:guards`).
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
* The JS implementation: `src/flan-js/codec-json/`, `src/flan-js/codec-fvj1/`,
  `src/flan-js/standard-pickles/`, `src/flan-js/error/export/ProblemCatalog.js`,
  `src/flan-js/std-builtins/`, `src/flan-js/std-print/`,
  `src/flan-js/std-core/private/TemplateRenderer.js` (`TemplateRenderer`), and
  `src/flan-system/core/tty.flan`.
* ECMA-262's [`Math.round()`](https://tc39.es/ecma262/#sec-math.round) and
  [`Number::exponentiate`](https://tc39.es/ecma262/#sec-numeric-types-number-exponentiate):
  how a `float` is rounded, and the special cases of `**`.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html): JSON.
* [`ryu-js`](https://crates.io/crates/ryu-js) (Apache-2.0 OR BSL-1.0): the text
  of a `float` in JSON.
