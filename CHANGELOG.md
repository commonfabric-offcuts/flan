Changelog
==
## Unreleased

* **A vat is initialized, then run** (a change to the protocol):
  `vats.make(...)` runs none of the program; `vat.init(...args) :: void`
  runs its initialization, once, before any run (`run` before `init` is
  the error `VatNotInitialized`, a second `init` is `VatAlreadyInitialized`,
  and an initialization which raises an error ends the vat, with
  `VatInitFailed`); and `vat.run(...)` only runs. A program which declares
  `fn main` has its other top-level code run by `init`, and may declare
  `fn init(...)`, which `vat.init(...)` calls with its arguments.

* **Top-level programs run in vats as state machines**: a vat of a program
  parsed with `form: @topLevel` gives its results one at a time:
  `vat.run(v)` starts a run against `v` and gives its first result,
  `vat.run()` the next, and either gives `void` once the run is exhausted.
  `flanCode.parse` takes `item:`, the name the value is bound under.

* **`fvi` runs its program in a vat**, as a top-level program: `init` once,
  then, per value read, `run(value)` and `run()` until `void` (with
  `--no-read`, `run()` alone), writing each result. Its output, errors, and
  exit statuses are as before. The program now has `stdin` (at its end
  where `fvi` reads its input from stdin) and `fileSystem`, as `flan`'s
  does. The functions which make a top-level program a state machine take
  none of its vat's sequence numbers, so the program numbers its `iota`s
  and objects in a vat as it does when run directly.

* **A vat is run with `vat.run(...)`**, a method of its own, in place of
  calling it (`vat(...)`, the method `op ()`), which a `Vat` no longer has.

* **A vat's children**: `vat.children :: [...Vat]` gives the vats a vat
  made, in the order made, ended ones included, each a `Vat` of the
  controller's own (the same object each time), callable and controllable:
  a controller reaches its whole tree of vats. A child stays listed, ended
  ones included, until the controller reaps it with `vat.reap(child)`,
  which takes only an ended child (else `VatNotEnded`, or `NotAChildVat` for
  one not listed); an ended vat keeps only why it ended and its children.

## 0.2.0 (2026-12-10)

Expressions over values have grown into a programming language. In brief:

* **Flan, the language** (and the project's new name): programs, functions,
  control flow, templates, and doc comments, with every operation defined
  as a method call, a documented AST, and the `flan` command to run
  programs.
* **Classes**, in the classic object-oriented mold, with a careful model of
  initialization.
* **Errors as values**, with `try`/`catch`/`finally`, catalogued problems,
  and errors that end the run where continuing would be unsafe.
* **Capabilities and vats**: no ambient authority; programs import what
  they're granted, and can run other programs in isolated vats.
* **Major progress on the data model and formats**, including classes for
  every value and limits chosen to be portable across JavaScript engines.
* **The manual and the conformance suite**, both much expanded.

## 0.1.0 (2026-10-31)

The first versioned release: the JavaScript reference implementation of the
`flan` library and the `fvi` CLI tool, with the manual as the authority
for everything below.

* **FVAL**, the Fabric Value syntax: every `FabricValue` type, including
  pickles `[: :]`, primitives `[= =]`, bytes and hashes `[# #]`, holes, and
  comments; the optional `fval1:` prefix; canonical simple-indented and
  compact output forms.
* **Formats**: FVJ1 (the Common Fabric JSON wire format), and JSON and JSONC
  in both directions, with `--write-format=<format>[:<variants>]`. Non-JSON
  types are refused rather than converted ("Death before confusion!").
* **Hashing**: `.hash` and `.hashUsing()`, with `fid1` built in and other
  algorithms registered through `Flan.init()`.
* **Expressions**: bracket, getter, and method steps over `value`, a literal,
  or a parenthesized expression; `;`-separated lists; `--read=nothing` for
  evaluating without input.
* **Terminal output**: colored output with light and dark default palettes,
  background detection, user palettes inline or from a file, width, right
  margin, border, and wrapping with a continuation marker; display width by
  grapheme cluster, with `.displayWidth` on strings.
* **Delivery**: `fvi` as a Node program and as a standalone binary; the
  library for Node and browsers.
* **Conformance suite**: 2327 cases in a shell-based format that any
  implementation can run, including the imported Common Fabric fixtures.
