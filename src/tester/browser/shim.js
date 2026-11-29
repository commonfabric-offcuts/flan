/**
 * Jest-compatible test harness for the browser bundle: defines the globals
 * `describe`, `test` (and `it`), `beforeAll`, `afterAll`, `beforeEach`,
 * `afterEach`, and `expect`, and `globalThis.__fabrivalRunTests()` which the
 * Playwright driver calls. `expect` is `@vitest/expect` (Jest's matchers on
 * top of `chai`), which works in a browser where Jest's own `expect` does not.
 *
 * Supported: nested `describe()`, async tests, `test.each()` and
 * `describe.each()` with array and tagged-template tables (an array table's
 * object rows get `$key` names, as in Jest), `test.skip()`. Not supported:
 * `test.only()` (a lint error anyway), timeouts, `test.todo()`.
 */

import { EachNames } from './EachNames.js';
import { JestAsymmetricMatchers, JestChaiExpect, JestExtend } from '@vitest/expect';
import * as chai from 'chai';

chai.use(JestExtend);
chai.use(JestChaiExpect);
chai.use(JestAsymmetricMatchers);

const expect = chai.expect;

const rootSuite = { name: '', suites: [], tests: [], beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] };
let currentSuite = rootSuite;

function describe(name, fn) {
  const suite = {
    name,
    suites:     [],
    tests:      [],
    beforeAll:  [],
    afterAll:   [],
    beforeEach: [],
    afterEach:  []
  };
  currentSuite.suites.push(suite);

  const previous = currentSuite;
  currentSuite = suite;
  try {
    fn();
  } finally {
    currentSuite = previous;
  }
}

function test(name, fn) {
  currentSuite.tests.push({ name, fn, skip: false });
}

test.skip = (name, fn) => {
  currentSuite.tests.push({ name, fn, skip: true });
};

// `test.each()` and `describe.each()`, whose table handling and names are
// `EachNames`'s (based on Jest's `jest-each`; see there).
test.each = (table, ...templateValues) => {
  const rows = EachNames.rowsOf(table, templateValues);

  return (name, fn) => {
    rows.forEach(({ args, row }, index) => {
      test(EachNames.nameOf(name, args, row, index), () => fn(...args));
    });
  };
};

describe.each = (table, ...templateValues) => {
  const rows = EachNames.rowsOf(table, templateValues);

  return (name, fn) => {
    rows.forEach(({ args, row }, index) => {
      describe(EachNames.nameOf(name, args, row, index), () => fn(...args));
    });
  };
};

globalThis.describe   = describe;
globalThis.test       = test;
globalThis.it         = test;
globalThis.beforeAll  = (fn) => currentSuite.beforeAll.push(fn);
globalThis.afterAll   = (fn) => currentSuite.afterAll.push(fn);
globalThis.beforeEach = (fn) => currentSuite.beforeEach.push(fn);
globalThis.afterEach  = (fn) => currentSuite.afterEach.push(fn);
globalThis.expect     = expect;

async function runSuite(
    suite, prefix, inheritedBefore, inheritedAfter, results) {
  const fullName   = suite.name ? [...prefix, suite.name] : prefix;
  const beforeEach = [...inheritedBefore, ...suite.beforeEach];
  const afterEach  = [...suite.afterEach, ...inheritedAfter];

  for (const fn of suite.beforeAll) {
    await fn();
  }

  for (const t of suite.tests) {
    const name = [...fullName, t.name].join(' > ');
    if (t.skip) {
      results.push({ name, status: 'skipped' });
      continue;
    }
    try {
      for (const fn of beforeEach) {
        await fn();
      }
      await t.fn();
      for (const fn of afterEach) {
        await fn();
      }
      results.push({ name, status: 'passed' });
    } catch (e) {
      results.push({ name, status: 'failed', error: (e && e.stack) ? String(e.stack) : String(e) });
    }
  }

  for (const sub of suite.suites) {
    await runSuite(sub, fullName, beforeEach, afterEach, results);
  }

  for (const fn of suite.afterAll) {
    await fn();
  }
}

globalThis.__fabrivalRunTests = async () => {
  const results = [];
  await runSuite(rootSuite, [], [], [], results);
  return results;
};
