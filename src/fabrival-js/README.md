JavaScript implementation of `fabrival` / `fvi`
===============================================

This includes:

* an implementation of the `fabrival` library for parsing, stringifying, and
  accessing `FabricValue` values.
* an implementation of the CLI tool `fvi`, as described in the manual
  (`docs/manual/fvi.md`).

The implementation in this directory is pure JavaScript, using modest
dependencies available via `npm`. As a standalone tool and library, it is
built to be run using Node, though other standalone JS runtimes may also work.
It is also built to be run in a browser environment.

## Layout

* `index.js`: the library's entry point; re-exports everything public.
* `lib/`: the library proper. Runtime-neutral: ECMAScript built-ins only, so
  that it runs unchanged in Node and in a browser. It is organized as
  submodules, one subdirectory each, with an `index.js` entry point. Listed
  from the bottom of the dependency order up:
  * `util/`: general utilities with no `FabricValue` knowledge (`Base64Url`,
    `IdentifierUtil`).
  * `error/`: the error classes: `FabrivalError` and its subclasses
    `FabrivalSyntaxError`, `FabrivalRuntimeError` (the language-level errors,
    whose texts the manual specifies), `FabrivalArgumentError` (misuse of this
    library's API), and `FabrivalInternalError` (a bug in this library).
  * `data-model/`: the in-memory representation of values. `BaseFabricValue`
    is the abstract base of every value. Each class defines the manual's
    accessors it supports as the model protocol, `_model_<name>` getters
    (`_model_length`, `_model_tag`, and so on; the names are listed in
    `ACCESSOR_NAMES`) plus `_model_get()` for the bracket form, each yielding
    a `FabricValue`; the base defines only `_model_type`. The implementation
    API is `typeName`, `equals()`, and each class's plain-named getters
    returning natural JS values (`length` as
    a number, `tag` as a string, `value` as the JS payload of a leaf type).
    The nineteen datatypes are its concrete subclasses, `FabricArray` through
    `FabricUndefined`; the four temporal types share `BaseTemporal`. `Hole`
    is the (non-value) array-hole sentinel.
  * `parser/`: `CharStream` (a bounded-lookahead character stream with marks),
    the tokenizers over it (`ValueTokenizer` for ordinary syntax,
    `HexTokenizer` for bytes content, `Base64UrlTokenizer` for a hash
    payload, `StringTokenizer` for the contents of a string literal, on
    `BaseTokenizer`; `WhitespaceTokenizer` for whitespace and comments, which
    the others compose), `Token`, `BaseParser` (recursive descent over
    tokens), and `ValueParser`.
  * `output/`: `Stringifier`, which produces the output forms.
  * `expression/`: `Expression`, accessor expression parsing and evaluation.

  Dependencies only point downward in that list, and never in a cycle. A file
  imports a sibling in its own submodule as `#x/<module>/<Name>`, and anything
  in another submodule only through that submodule's entry point, as
  `#x/<module>`. `scripts/dev-lint` checks all of this
  (`src/tester/lint/check-deps.js`).
* `bin/fvi.js`: the CLI. The only place that touches Node-specific things
  (`process`, stdin, the filesystem).
* `tests/`: unit tests, `<Subject>.test.js`, Jest-style. They run under Node
  (with Jest) and in Chromium (bundled, with a Jest-compatible harness); see
  `src/tester/README.md`.

Nothing is built or installed in this directory. `scripts/dev-build` copies it
to `out/fabrival-js/` and installs dependencies there; `scripts/dev-test` runs
the tests from there. See `docs/development/building.md`.
