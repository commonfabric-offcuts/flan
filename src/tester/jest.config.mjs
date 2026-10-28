/**
 * Jest configuration for the Node run of a JS tree's unit tests. `rootDir` is
 * supplied on the command line by `scripts/dev-test`, pointing at the built
 * tree under `out/`.
 *
 * See <https://jestjs.io/docs/configuration>.
 */

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisDir = dirname(fileURLToPath(import.meta.url));

export default {
  // A product tree's tests live inside its assembled packages, under
  // `node_modules/@this/<package>/test/`; this tooling's own live in `test/`.
  testMatch: [
    '<rootDir>/node_modules/@this/*/test/**/*.test.{js,mjs,cjs}',
    '<rootDir>/test/**/*.test.{js,mjs,cjs}'
  ],

  // Tests get at this tooling (notably `conformance/`) as `fabrival-tester/`,
  // without it having to be installed into the tree under test. The browser
  // bundler does the same with an `esbuild` alias.
  moduleNameMapper: {
    '^fabrival-tester/(.*)$': `${thisDir}/$1`
  },

  // The code is plain ES modules; no transformation wanted.
  transform: {},

  // Without this, there is a "secret" ignore pattern which prevents any files
  // under a `node_modules` directory from being found.
  haste: {
    retainAllFiles: true
  },

  // Without explicitly setting this to an empty array, `/node_modules/` would
  // be ignored, which is exactly where a product tree's tests are.
  testPathIgnorePatterns: []
};
