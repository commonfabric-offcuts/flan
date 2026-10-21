// Jest configuration for the Node run of a JS tree's unit tests. `rootDir` is
// supplied on the command line by `scripts/dev-test`, pointing at the built
// tree under `out/`.
//
// See <https://jestjs.io/docs/configuration>.

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisDir = dirname(fileURLToPath(import.meta.url));

export default {
  testMatch: ['<rootDir>/tests/**/*.test.{js,mjs,cjs}'],

  // Tests get at this tooling (notably `conformance/`) as `fabrival-tester/`,
  // without it having to be installed into the tree under test. The browser
  // bundler does the same with an `esbuild` alias.
  moduleNameMapper: {
    '^fabrival-tester/(.*)$': `${thisDir}/$1`
  },

  // The code is plain ES modules; no transformation wanted.
  transform: {},

  // Do not pick up anything from any `node_modules`.
  testPathIgnorePatterns: ['/node_modules/']
};
