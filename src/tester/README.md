Tester
======

Test tooling for the JavaScript trees. Nothing in here is part of the product;
`scripts/dev-build` copies it to `out/tester/` and installs its dependencies
there, and `scripts/dev-test` drives it.

* `jest.config.mjs`: configuration for the Node run, which uses Jest proper.
  The tree under test is passed as `--rootDir`.
* `browser/`: the Chromium run. `build-bundle.js` uses `esbuild` to bundle a
  tree's `tests/**/*.test.js` together with `shim.js`, a small Jest-compatible
  harness (`describe`, `test`, hooks, `test.each`) whose `expect` is
  `@vitest/expect`. `run.js` loads the bundle in headless Chromium via
  Playwright and reports.
* `conformance/`: the conformance suite tooling, over the cases in the
  top-level `conformance/` directory.
  * `ConformanceUtil.js`: parser for the case files, runtime-neutral. The one
    parser of that format; every consumer below goes through it.
  * `FileLoader.js`: reads the case files from disk (Node).
  * `generate-files.js`: writes the case files into a module,
    `conformance/generated/files.js` (build output; `scripts/dev-build` makes
    it), so that unit tests can get at them in the browser.
  * `run-cli.js`: the implementation-agnostic runner, which drives any `fvi`
    command line against the cases and reports. `scripts/dev-conformance`
    wraps it.
* `lint/check-deps.js`: checks a product tree's `lib/` submodule structure
  (no circular dependencies; cross-submodule imports only through entry
  points). `scripts/dev-lint` runs it.
* `tests/`: this tooling's own unit tests (for `ConformanceUtil`), run the same
  way as a product tree's.

The same test files run in both places; write them to Jest's API and stay
within what `shim.js` supports (see its header comment).

Tests in any tree import this tooling as `fabrival-tester/<path>`, for example
`fabrival-tester/conformance/ConformanceUtil.js`. Nothing is installed into the
tree to make that work: `jest.config.mjs` maps the prefix with
`moduleNameMapper`, and `build-bundle.js` with an `esbuild` alias, both to this
directory.
