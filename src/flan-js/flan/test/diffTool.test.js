/**
 * Runs the build comparison tool (`flan-tester/diff/`, which
 * `scripts/dev-diff` wraps) over the library, in process: checks each
 * generator's items against the library (a text meant to be of a type reads
 * as one value of that type, and one meant to be an error does not read),
 * and compares the library's `fvi` with itself, and with an altered copy
 * (one message text changed, as by a wrapper of `Fvi.run()`), over part of
 * the conformance suite's values and generated items; and does the like with
 * `flan`, over generated programs.
 */

import * as library from '@this/flan';
import { FlanCmd } from '@this/flan-cmd';
import { Fvi } from '@this/fvi';
import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { ValuesDecoder } from 'flan-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'flan-tester/conformance/generated/files.js';
import { Differ } from 'flan-tester/diff/Differ.js';
import { Expectations } from 'flan-tester/diff/Expectations.js';
import { FlanMode } from 'flan-tester/diff/FlanMode.js';
import { Generators } from 'flan-tester/diff/Generators.js';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { Minimizer } from 'flan-tester/diff/Minimizer.js';
import { Mode } from 'flan-tester/diff/Mode.js';
import { SuiteCorpus } from 'flan-tester/diff/SuiteCorpus.js';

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
 * @returns {Array<import('flan-tester/diff/CorpusItem.js').CorpusItem>}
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
  await library.Flan.init();
});

describe('the generators, against the library', () => {
  const generators = Generators.VALUES.filter(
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

describe.each(Generators.PROGRAMS.map((g) => g.name))(
  'the programs of `%s`, run by `flan`', (name) => {
    const flan = new InProcessBuild('flan', FlanCmd, 'flan');
    const mode = FlanMode.named((name === 'modules') ? 'project' : 'eval');

    test('do many different things, and are not stopped by one mistake', async () => {
      const count    = 200;
      const outcomes = new Map();
      let   ran      = 0;

      for (const item of Generators.named(name).items(1, count).slice(-count)) {
        const { args, stdin, files } = mode.invocationOf(item);
        const { status, stderr }     = await flan.run(args, stdin, files);

        if (status === 0) {
          ran++;
        } else {
          const message = stderr.split('\n')[0]
            .replace(/^\S+: /, '').replace(/`[^`]*`/g, '`_`');
          outcomes.set(message, (outcomes.get(message) ?? 0) + 1);
        }
      }

      if ((name === 'texts') || (name === 'char-programs')) {
        // These are made to run, and to say what they made (see
        // `splitSurrogatePairs.test.js`), or what the error was.
        expect(ran).toBe(count);
        return;
      }

      // Well under what each generator does (from 7% running to 38%, and at
      // most 29% with one message), and well over what one does whose programs
      // share a mistake. The programs of `malformed-programs` are made not to
      // run, though a few do.
      expect(ran).toBeGreaterThan(
        (name === 'malformed-programs') ? 0 : (count * 0.03));
      expect(outcomes.size).toBeGreaterThan(10);
      expect(Math.max(...outcomes.values())).toBeLessThan(count * 0.5);
    });
  });

describe('comparing builds of `flan`', () => {
  /** @type {{ run: Function }} An altered `flan`, as {@link ALTERED_FVI}. */
  const ALTERED_FLAN = {
    run: (args, io) => FlanCmd.run(args, {
      ...io,
      write: (fd, text) => io.write(fd, text.replaceAll('zero', 'nought'))
    })
  };

  const items = [
    ...Generators.named('calls').items(1, 30),
    ...Generators.named('control').items(1, 30),
    ...Generators.named('ints').items(1, 0).slice(0, 10)
  ];

  test('finds the library\'s `flan` identical to itself, in each mode', async () => {
    const report = await new Differ({
      baseline: new InProcessBuild('baseline', FlanCmd, 'flan'),
      tree:     new InProcessBuild('tree', FlanCmd, 'flan'),
      modes:    FlanMode.ALL
    }).run(items);

    // A program is run in three modes, and a value's text in one.
    expect(report.runCount).toBe(((items.length - 10) * 3) + 10);
    expect(report.unexplainedCount).toBe(0);
  });

  test('finds the difference of an altered copy, and a small input for it', async () => {
    const differ = new Differ({
      baseline: new InProcessBuild('baseline', FlanCmd, 'flan'),
      tree:     new InProcessBuild('altered', ALTERED_FLAN, 'flan'),
      modes:    [FlanMode.named('eval')]
    });
    const [difference] = (await differ.run(items)).differences;
    const smallest     = await new Minimizer(difference,
      (item, mode) => differ.compareOne(item, mode)).run();

    // A division by zero, or a `throw` of the error which one is.
    expect(Utf8.decode(smallest.item.bytes)).toMatch(
      /^(?:\(?\w+\/0\)?|throw#core\.problem\.DivisionByZero@1\{\})$/);
    expect(smallest.kind).toBe(difference.kind);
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
      expect:   Expectations.parse('wanted: s/Expected/Wanted/g\n', 'r')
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
