/**
 * Runs the build comparison tool (`fabrival-tester/diff/`, which
 * `scripts/dev-diff` wraps) over the library, in process: checks each
 * generator's items against the library (a text meant to be of a type reads
 * as one value of that type, and one meant to be an error does not read),
 * and compares the library's `fvi` with itself, and with an altered copy
 * (one message text changed, as by a wrapper of `Fvi.run()`), over part of
 * the conformance suite's values and generated items.
 */

import * as library from '@this/fabrival';
import { Fvi } from '@this/fvi';
import { CaseFile } from 'fabrival-tester/conformance/CaseFile.js';
import { ValuesDecoder } from 'fabrival-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';
import { Differ } from 'fabrival-tester/diff/Differ.js';
import { Generators } from 'fabrival-tester/diff/Generators.js';
import { InProcessBuild } from 'fabrival-tester/diff/InProcessBuild.js';
import { Mode } from 'fabrival-tester/diff/Mode.js';
import { RewriteRule } from 'fabrival-tester/diff/RewriteRule.js';
import { SuiteCorpus } from 'fabrival-tester/diff/SuiteCorpus.js';

const { Fval1Parser, Utf8 } = library;

/**
 * @type {{ run: Function }} An altered `fvi`: the library's, with every
 * `Expected` it writes written as `Wanted`.
 */
const ALTERED_FVI = {
  run: (args, io) => Fvi.run(args, {
    ...io,
    write: (fd, text) => io.write(fd, text.replaceAll('Expected', 'Wanted'))
  })
};

/**
 * Gets the corpus of the comparisons: the values of the suite's FVAL1
 * syntax and `int` areas, and the generated `ints` and `malformed` items.
 *
 * @returns {Array<import('fabrival-tester/diff/CorpusItem.js').CorpusItem>}
 *   The items.
 */
function corpus() {
  const files = CaseFile.parseAll(CONFORMANCE_FILES,
    ValuesDecoder.forLibrary({ Fval1Parser, Utf8 }))
    .filter((f) => /^fval1\/(syntax|types\/int)\//.test(f.path));

  return [
    ...SuiteCorpus.itemsOf(files),
    ...Generators.named('ints').items(1, 10, library),
    ...Generators.named('malformed').items(1, 30, library)
  ];
}

/**
 * Tells what an FVAL1 text reads as.
 *
 * @param {string} text The text.
 * @returns {string} The type of the one value it holds, or `error` if it
 *   does not read as one value.
 */
function readsAs(text) {
  try {
    return Fval1Parser.parseOne(text).typeName;
  } catch {
    return 'error';
  }
}

beforeAll(async () => {
  await library.Fabrival.init();
});

describe('the generators, against the library', () => {
  const generators = Generators.ALL.filter(
    (g) => !['documents', 'malformed'].includes(g.name));

  describe.each(generators.map((g) => g.name))('%s', (name) => {
    const generator = Generators.named(name);

    test('makes texts that read as what they claim', () => {
      for (const item of generator.items(1, 20, library)) {
        const text = Utf8.decode(item.bytes);

        if (item.claim !== 'any') {
          // The text is in the comparison, to name it when it fails.
          expect([text, readsAs(text)]).toStrictEqual([text, item.claim]);
        }
      }
    });
  });

  test('`documents` makes texts that read', () => {
    for (const item of Generators.named('documents').items(1, 6, library)) {
      expect(() => [...Fval1Parser.parseStream(Utf8.decode(item.bytes))])
        .not.toThrow();
    }
  });

  test('`malformed` makes texts mostly not well-formed', () => {
    const items  = Generators.named('malformed').items(1, 100, library);
    const errors = items.filter(
      (item) => readsAs(Utf8.decode(item.bytes)) === 'error');

    expect(errors.length).toBeGreaterThan(50);
  });
});

describe('comparing builds', () => {
  const items = corpus();

  test('finds the library\'s `fvi` identical to itself', async () => {
    const report = await new Differ({
      baseline: new InProcessBuild('baseline', Fvi),
      tree:     new InProcessBuild('tree', Fvi),
      modes:    Mode.ALL
    }).run(items);

    expect(report.runCount).toBe(items.length * Mode.ALL.length);
    expect(report.unexplainedCount).toBe(0);
  });

  test('finds and classes the difference of an altered copy', async () => {
    const report = await new Differ({
      baseline: new InProcessBuild('baseline', Fvi),
      tree:     new InProcessBuild('altered', ALTERED_FVI),
      modes:    [Mode.named('fval1'), Mode.named('fvj1')]
    }).run(items);
    const differences = report.differences;

    expect(differences.length).toBeGreaterThan(0);

    for (const d of differences) {
      expect(d.className).toBe('both fail with different messages');
      expect(d.tree.stderr).toBe(d.baseline.stderr.replaceAll('Expected', 'Wanted'));
    }
  });

  test('counts that difference as explained by an `expect` rule', async () => {
    const report = await new Differ({
      baseline: new InProcessBuild('baseline', Fvi),
      tree:     new InProcessBuild('altered', ALTERED_FVI),
      modes:    [Mode.named('fval1'), Mode.named('fvj1')],
      expect:   RewriteRule.parseFile('wanted: s/Expected/Wanted/g\n', 'r')
    }).run(items);

    expect(report.explainedCount).toBeGreaterThan(0);
    expect(report.unexplainedCount).toBe(0);
  });

  test('finds the library\'s `fvi` identical to itself via FVJ1', async () => {
    const differ = new Differ({
      baseline: new InProcessBuild('baseline', Fvi),
      tree:     new InProcessBuild('tree', Fvi),
      modes:    [Mode.named('fval1'), Mode.named('hash')],
      via:      'fvj1'
    });
    const report = await differ.run(items);

    expect(report.unexplainedCount).toBe(0);
    expect(differ.viaSummary).toMatch(/^fvj1: [1-9][0-9]* written by the baseline, 0 by the tree, [1-9][0-9]* read by neither/);
  });
});
