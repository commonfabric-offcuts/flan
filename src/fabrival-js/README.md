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
  that it runs unchanged in Node and in a browser. Modules import each other
  as `#x/<Name>`. `ValueUtil.js` documents the in-memory representation of
  each type; `BaseParser.js` is the shared lexical layer under `ValueParser`
  and `Expression`; `Stringifier.js` produces the output forms.
* `bin/fvi.js`: the CLI. The only place that touches Node-specific things
  (`process`, stdin, the filesystem).
* `tests/`: unit tests, `<Subject>.test.js`, Jest-style. They run under Node
  (with Jest) and in Chromium (bundled, with a Jest-compatible harness); see
  `src/tester/README.md`.

Nothing is built or installed in this directory. `scripts/dev-build` copies it
to `out/fabrival-js/` and installs dependencies there; `scripts/dev-test` runs
the tests from there. See `docs/development/building.md`.
