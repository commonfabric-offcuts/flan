// Jest configuration for the Node run of a JS tree's unit tests. `rootDir` is
// supplied on the command line by `scripts/dev-test`, pointing at the built
// tree under `out/`.
//
// See <https://jestjs.io/docs/configuration>.

export default {
  testMatch: ['<rootDir>/tests/**/*.test.{js,mjs,cjs}'],

  // The code is plain ES modules; no transformation wanted.
  transform: {},

  // Do not pick up anything from any `node_modules`.
  testPathIgnorePatterns: ['/node_modules/']
};
