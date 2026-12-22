import { BaseBuild } from 'flan-tester/diff/BaseBuild.js';
import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { Differ } from 'flan-tester/diff/Differ.js';
import { Expectations } from 'flan-tester/diff/Expectations.js';
import { Mode } from 'flan-tester/diff/Mode.js';
import { RewriteRule } from 'flan-tester/diff/RewriteRule.js';
import { RunOutcome } from 'flan-tester/diff/RunOutcome.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * A build of a small made-up `fvi`, enough to exercise the comparison: it
 * reads each input (stdin, or each `--read-from` file in turn) as one text,
 * `<syntax>:<value>` for its own syntax (`old` or `new`) and
 * `fvj1:<value>` with `--read-format=fvj1`, and writes `fvj1:<value>` for
 * `--write-format=fvj1` and the value, as changed by the build, otherwise.
 * A text of another form, or one holding `!`, is an error naming its source,
 * at which the run stops with status 1, as `fvi` does.
 */
class FakeBuild extends BaseBuild {
  /** @type {string} The syntax it reads. */
  #syntax;

  /** @type {boolean} Whether it prefers series. */
  #series;

  /** @type {(value: string) => string} Function that changes a value. */
  #change;

  /** @type {Array<ReadonlyArray<string>>} The arguments of each run. */
  runs = [];

  /**
   * Constructs an instance.
   *
   * @param {object} [options] The options.
   * @param {string} [options.syntax] The syntax it reads.
   * @param {boolean} [options.series] Whether it prefers series.
   * @param {(value: string) => string} [options.change] Function that
   *   changes a value.
   */
  constructor({ syntax = 'old', series = false, change = (v) => v } = {}) {
    super(`fake-${syntax}`);
    this.#syntax = syntax;
    this.#series = series;
    this.#change = change;
  }

  /** @override */
  _impl_kind() {
    return 'fake';
  }

  /** @override */
  _impl_prefersSeries() {
    return this.#series;
  }

  /** @override */
  async _impl_run(args, stdin, files) {
    const option  = (name) =>
      args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const names   = args.filter((a) => a.startsWith('--read-from='))
      .map((a) => a.slice('--read-from='.length));
    const inputs  = (names.length === 0)
      ? [['stdin', stdin]]
      : names.map((n) => [n, files.get(n)]);
    const prefix  = (option('read-format') === 'fvj1')
      ? 'fvj1:'
      : `${this.#syntax}:`;
    let   out     = '';

    this.runs.push(args);

    for (const [name, bytes] of inputs) {
      const text = decoder.decode(bytes).trim();

      if (!text.startsWith(prefix) || text.includes('!')) {
        return new RunOutcome(1, out, `fvi: ${name}:1:1: Bad.\n`);
      }

      const value = text.slice(prefix.length);
      out += (option('write-format') === 'fvj1')
        ? `fvj1:${value}\n`
        : `${this.#change(value)}\n`;
    }

    return new RunOutcome(0, out, '');
  }
}

const item = (text) => new CorpusItem(text, 'fval1', encoder.encode(text));
const items = (texts) => texts.map(item);
const MODES = [Mode.named('fval1'), Mode.named('hash')];

describe('run()', () => {
  test('finds two builds that behave alike identical', async () => {
    const report = await new Differ({
      baseline: new FakeBuild(),
      tree:     new FakeBuild(),
      modes:    MODES
    }).run(items(['old:1', 'old:2', 'old:!']));

    expect(report.runCount).toBe(6);
    expect(report.identicalCount).toBe(6);
    expect(report.unexplainedCount).toBe(0);
  });

  test('finds and classes a difference, with its details', async () => {
    const report = await new Differ({
      baseline: new FakeBuild(),
      tree:     new FakeBuild({ change: (v) => v.replace('x', 'y') }),
      modes:    [Mode.named('fval1')]
    }).run(items(['old:1', 'old:x', 'old:!']));

    expect(report.unexplainedCount).toBe(1);

    const [difference] = report.differences;

    expect(difference.className).toBe('stdout differs');
    expect(difference.mode.name).toBe('fval1');
    expect(difference.baselineInput.source).toBe('old:x');
    expect(difference.baseline.stdout).toBe('x\n');
    expect(difference.tree.stdout).toBe('y\n');
    expect(difference.treeArgs).toStrictEqual(
      ['--read-format=fval1', '--write-format=fval1']);
  });

  test('counts a difference that an `expect` rule removes as explained', async () => {
    const report = await new Differ({
      baseline: new FakeBuild(),
      tree:     new FakeBuild({ change: (v) => v.replace('x', 'y') }),
      modes:    [Mode.named('fval1')],
      expect:   Expectations.parse('x-is-y: s/x/y/\n', 'r')
    }).run(items(['old:1', 'old:x']));

    expect(report.explainedCount).toBe(1);
    expect(report.unexplainedCount).toBe(0);
    expect(report.lines(0)).toContain('         1  x-is-y');
  });
});

describe('run(), with series', () => {
  test('counts a series with identical outcomes as identical, in few runs', async () => {
    const baseline = new FakeBuild({ series: true });
    const tree     = new FakeBuild();
    const differ   = new Differ({ baseline, tree, modes: [Mode.named('fval1')] });
    const report   = await differ.run(
      items(['old:0', 'old:1', 'old:2', 'old:3', 'old:4!', 'old:5', 'old:6']));

    expect(report.runCount).toBe(7);
    expect(report.identicalCount).toBe(7);

    // One run of the series up to the failure, at `in-4`, and one of the
    // rest.
    expect(differ.buildRuns).toBe(4);
    expect(baseline.runs[0]).toContain('--read-from=in-4.fval');
    expect(baseline.runs[1]).toStrictEqual([
      '--read-format=fval1', '--write-format=fval1',
      '--read-from=in-0.fval', '--read-from=in-1.fval'
    ]);
  });

  test('runs each item of a series alone when the series differs', async () => {
    const differ = new Differ({
      baseline:   new FakeBuild({ series: true }),
      tree:       new FakeBuild({ change: (v) => v.replace('x', 'y') }),
      modes:      [Mode.named('fval1')],
      seriesSize: 4
    });
    const report = await differ.run(
      items(['old:0', 'old:x', 'old:2', 'old:3', 'old:4', 'old:5']));

    expect(report.identicalCount).toBe(5);
    expect(report.unexplainedCount).toBe(1);
    expect(report.differences[0].baselineInput.source).toBe('old:x');

    // A series of 4 that differs, then each of its items alone; and a series
    // of 2 that does not.
    expect(differ.buildRuns).toBe(2 * (1 + 4 + 1));
  });

  test('runs items of different formats in different series', async () => {
    const baseline = new FakeBuild({ series: true });
    const differ   = new Differ({
      baseline, tree: new FakeBuild(), modes: [Mode.named('fval1')]
    });

    await differ.run([
      ...items(['old:1', 'old:2']),
      new CorpusItem('j', 'fvj1', encoder.encode('fvj1:3'))
    ]);

    expect(baseline.runs.map((r) => r[0]))
      .toStrictEqual(['--read-format=fval1', '--read-format=fvj1']);
  });
});

describe('run(), with `via`', () => {
  test('gives both builds the same value when they read different syntaxes', async () => {
    const differ = new Differ({
      baseline: new FakeBuild({ syntax: 'old' }),
      tree:     new FakeBuild({ syntax: 'new' }),
      modes:    MODES,
      via:      'fvj1'
    });
    const report = await differ.run(items(['old:1', 'new:2', 'other:3']));

    // The item neither reads fails alike on both.
    expect(report.unexplainedCount).toBe(0);
    expect(report.identicalCount).toBe(6);
    expect(differ.viaSummary).toBe('fvj1: 1 written by the baseline, 1 by '
      + 'the tree, 1 read by neither (given to both as they are)');
  });

  test('finds the difference without `via`', async () => {
    const report = await new Differ({
      baseline: new FakeBuild({ syntax: 'old' }),
      tree:     new FakeBuild({ syntax: 'new' }),
      modes:    [Mode.named('fval1')]
    }).run(items(['old:1']));

    expect(report.differences[0].className).toBe('status 0 against 1');
  });

  test('shows each build\'s input of a difference, converted', async () => {
    const report = await new Differ({
      baseline: new FakeBuild({ syntax: 'old' }),
      tree:     new FakeBuild({ syntax: 'new', change: (v) => `${v}!` }),
      modes:    [Mode.named('fval1')],
      via:      'fvj1'
    }).run(items(['old:1']));
    const [difference] = report.differences;

    expect(decoder.decode(difference.treeInput.bytes)).toBe('fvj1:1\n');
    expect(difference.treeInput.format).toBe('fvj1');
    expect(difference.treeInput.source).toBe('old:1');
  });
});

describe('run(), with maps', () => {
  test('rewrites each build\'s input by its rules', async () => {
    const report = await new Differ({
      baseline:    new FakeBuild({ syntax: 'old' }),
      tree:        new FakeBuild({ syntax: 'new' }),
      modes:       MODES,
      baselineMap: RewriteRule.parseFile('back: s/^new:/old:/\n', 'r')
    }).run(items(['new:1', 'new:2']));

    expect(report.identicalCount).toBe(4);
  });

  test('can rewrite the tree\'s input instead', async () => {
    const report = await new Differ({
      baseline: new FakeBuild({ syntax: 'old' }),
      tree:     new FakeBuild({ syntax: 'new' }),
      modes:    MODES,
      treeMap:  RewriteRule.parseFile('forward: s/^old:/new:/\n', 'r')
    }).run(items(['old:1']));

    expect(report.identicalCount).toBe(2);
  });
});

describe('run(), with `confirm`', () => {
  /**
   * Compares a baseline, confirmed by another build, with a tree which behaves
   * as `FakeBuild` does unless it is given another way.
   *
   * @param {(value: string) => string} confirmChange How the confirming build
   *   changes a value.
   * @param {BaseBuild} [tree] The tree.
   * @returns {Promise<{ report: object, baseline: FakeBuild,
   *   confirm: FakeBuild }>} The report, and the builds.
   */
  async function run(confirmChange, tree = new FakeBuild()) {
    const baseline = new FakeBuild({ change: (v) => v.replace('x', 'y') });
    const confirm  = new FakeBuild({ change: confirmChange });
    const report   = await new Differ({
      baseline, confirm, tree, modes: [Mode.named('fval1')]
    }).run(items(['old:1', 'old:x']));

    return { report, baseline, confirm };
  }

  test('counts no difference which the confirming build does not show', async () => {
    const { report, confirm } = await run((v) => v);

    expect(report.identicalCount).toBe(2);
    expect(confirm.runs.length).toBe(1);
  });

  test('reports what the confirming build does', async () => {
    const { report } = await run((v) => v.replace('x', 'z'));

    expect(report.differences.map((d) => d.baseline.stdout))
      .toStrictEqual(['z\n']);
  });

  test('does not run the baseline where the tree ran out of time', async () => {
    const { report, baseline } = await run((v) => v,
      new (class extends FakeBuild {
        /** @override */
        async _impl_run() {
          return RunOutcome.TIMED_OUT;
        }
      })());

    expect(baseline.runs).toStrictEqual([]);
    expect(report.unexplainedCount).toBe(2);
  });
});

describe('constructor', () => {
  test('throws for `via` and maps together', () => {
    expect(() => new Differ({
      baseline: new FakeBuild(),
      tree:     new FakeBuild(),
      modes:    MODES,
      via:      'fvj1',
      treeMap:  RewriteRule.parseFile('x: s/a/b/\n', 'r')
    })).toThrow();
  });

  test('throws for a format to go via that is neither FVJ1 nor FVAL1', () => {
    expect(() => new Differ({
      baseline: new FakeBuild(),
      tree:     new FakeBuild(),
      modes:    MODES,
      via:      'json'
    })).toThrow();
  });
});
