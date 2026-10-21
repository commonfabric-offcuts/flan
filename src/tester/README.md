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

The same test files run in both places; write them to Jest's API and stay
within what `shim.js` supports (see its header comment).
