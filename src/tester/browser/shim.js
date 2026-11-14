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

// Formats a `test.each()` name with Jest's `%s`-style placeholders and `$key`
// references into object rows. Based on the behavior of Jest's `jest-each`
// (<https://github.com/jestjs/jest/tree/main/packages/jest-each>, MIT): the
// placeholder set and interpolation rules are its; the code is this file's.
// A value shown by `%j`, `%o`, `%p`, or a `$key` reference is rendered with
// `JSON.stringify()` (in `stringify()` below, for the last two), so that a
// name reads as Jest prints it under Node: this reproduces Jest's own output,
// and is not a rendering of the value in this project's manner.
function formatName(name, args, row) {
  let argIndex = 0;
  let result = name.replace(/%[spdifjo%#]/g, (spec) => {
    if (spec === '%%') {
      return '%';
    } else if (spec === '%#') {
      return String(argIndex);
    }
    const arg = args[argIndex++];
    switch (spec) {
      case '%j':
      case '%o': return JSON.stringify(arg);
      case '%p': return stringify(arg);
      default:   return String(arg);
    }
  });

  if (row !== null) {
    result = result.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, key) => {
      return (key in row) ? stringify(row[key]) : match;
    });
  }

  return result;
}

// Renders a value as Jest shows it in a test's name: a string quoted as JSON
// text, a `bigint` with its `n`, and anything else as `JSON.stringify()` gives
// it, or as `String()` does where that gives nothing or throws.
function stringify(value) {
  switch (typeof value) {
    case 'string': {
      return JSON.stringify(value);
    }

    case 'bigint': {
      return `${value}n`;
    }

    case 'undefined': {
      return 'undefined';
    }

    case 'symbol': {
      return value.toString();
    }

    default: {
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    }
  }
}

// Parses a tagged-template table (`test.each\`a | b\n${1} | ${2}\``) into
// rows, each an object keyed by the header names. Based on the table form of
// Jest's `jest-each` (see `formatName()` above).
function tableFromTemplate(strings, values) {
  const headers = strings[0].trim().split(/\s*\|\s*/);
  const rows    = [];
  const perRow  = headers.length;

  for (let i = 0; i < values.length; i += perRow) {
    const row = {};
    headers.forEach((header, j) => {
      row[header] = values[i + j];
    });
    rows.push(row);
  }

  return rows;
}

// Turns an `each` table (an array, or a tagged template's parts) into rows,
// each `{ args, row }`: the arguments to call with, and the object (if any)
// that `$key` references in the name resolve against.
function rowsOf(table, templateValues) {
  if (Array.isArray(table) && !('raw' in table)) {
    return table.map((entry) => {
      const isObject = (entry !== null) && (typeof entry === 'object')
        && !Array.isArray(entry);
      return {
        args: Array.isArray(entry) ? entry : [entry],
        row:  isObject ? entry : null
      };
    });
  }

  return tableFromTemplate(table, templateValues)
    .map((row) => ({ args: [row], row }));
}

test.each = (table, ...templateValues) => {
  const rows = rowsOf(table, templateValues);

  return (name, fn) => {
    for (const { args, row } of rows) {
      test(formatName(name, args, row), () => fn(...args));
    }
  };
};

describe.each = (table, ...templateValues) => {
  const rows = rowsOf(table, templateValues);

  return (name, fn) => {
    for (const { args, row } of rows) {
      describe(formatName(name, args, row), () => fn(...args));
    }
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
