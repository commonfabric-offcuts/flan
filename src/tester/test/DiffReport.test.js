import { CorpusItem } from 'fabrival-tester/diff/CorpusItem.js';
import { DiffReport } from 'fabrival-tester/diff/DiffReport.js';
import { Difference } from 'fabrival-tester/diff/Difference.js';
import { Expectations } from 'fabrival-tester/diff/Expectations.js';
import { ItemInputs } from 'fabrival-tester/diff/ItemInputs.js';
import { Mode } from 'fabrival-tester/diff/Mode.js';
import { RunOutcome } from 'fabrival-tester/diff/RunOutcome.js';
import { Verdict } from 'fabrival-tester/diff/Verdict.js';

const input = new CorpusItem('generated ints #1', 'fval1',
  new TextEncoder().encode('1\n'));

/**
 * Makes an unexplained difference.
 *
 * @param {string} className The class.
 * @param {string} modeName The mode.
 * @returns {Difference} The difference.
 */
function differenceOf(className, modeName) {
  const mode = Mode.named(modeName);

  return new Difference({
    item:          input,
    baselineInput: input,
    treeInput:     input,
    mode,
    baselineArgs:  mode.argsFor('fval1'),
    treeArgs:      mode.argsFor('fval1'),
    baseline:      new RunOutcome(0, '1\n', ''),
    tree:          new RunOutcome(0, '2\n', ''),
    className
  });
}

/**
 * Makes a report of three identical runs, two explained by a rule, and
 * three unexplained differences in two classes.
 *
 * @returns {DiffReport} The report.
 */
function reportOf() {
  const report = new DiffReport();

  for (let i = 0; i < 3; i++) {
    report.record(Verdict.IDENTICAL, null);
  }

  report.record(new Verdict('explained', 'rename'), null);
  report.record(new Verdict('explained', 'rename'), null);

  for (const [className, mode] of [['stdout differs', 'fval1'],
    ['stdout differs', 'fvj1'], ['status 0 against 1', 'hash']]) {
    report.record(new Verdict('unexplained', className),
      differenceOf(className, mode));
  }

  return report;
}

describe('DiffReport', () => {
  test('counts the verdicts', () => {
    const report = reportOf();

    expect(report.runCount).toBe(8);
    expect(report.identicalCount).toBe(3);
    expect(report.explainedCount).toBe(2);
    expect(report.unexplainedCount).toBe(3);
    expect(report.differences.length).toBe(3);
  });

  test('throws for an unexplained verdict without its difference', () => {
    expect(() => new DiffReport()
      .record(new Verdict('unexplained', 'x'), null)).toThrow();
  });

  test('reports the counts, each class with its count by mode, largest first', () => {
    const lines = reportOf().lines(0);

    expect(lines).toStrictEqual([
      'runs compared:         8',
      'identical:             3',
      'explained:             2',
      '         2  rename',
      'unexplained:           3',
      '         2  stdout differs  (fval1 1, fvj1 1)',
      '         1  status 0 against 1  (hash 1)'
    ]);
  });

  test('shows up to the given number of each class in full', () => {
    const lines = reportOf().lines(1);

    expect(lines).toContain('== stdout differs (2)');
    expect(lines).toContain(
      '-- 1 of 2: generated ints #1; mode fval1');
    expect(lines).not.toContain(
      '-- 2 of 2: generated ints #1; mode fvj1');
    expect(lines).toContain('(1 more of this class not shown)');
    expect(lines).toContain('-- 1 of 1: generated ints #1; mode hash');
    expect(reportOf().shownCount(1)).toBe(2);
    expect(reportOf().shownCount(Infinity)).toBe(3);
  });

  test('shows a difference\'s input, arguments, and both outcomes', () => {
    expect(DiffReport.linesOfDifference(
      differenceOf('stdout differs', 'fval1'), 1, 1)).toStrictEqual([
      '-- 1 of 1: generated ints #1; mode fval1',
      '  input (fval1):',
      '    | 1',
      '  args: --read-format=fval1 --write-format=fval1',
      '  baseline: status 0',
      '   stdout:',
      '    | 1',
      '   stderr: empty',
      '  tree: status 0',
      '   stdout:',
      '    | 2',
      '   stderr: empty'
    ]);
  });
});

describe('DiffReport, with expectations', () => {
  const FILE = [
    'one: s/a/b/',
    'two: s/c/d/',
    'stale: s/zzz/y/',
    'expect hashes',
    '  modes: hash',
    '  input: /KeyPair/',
    '  status: any',
    'expect never',
    '  input: /nothing like this/',
    '  status: any',
    ''
  ].join('\n');

  const pairOf = (text) => {
    const item = new CorpusItem('x', 'fval1', new TextEncoder().encode(text));
    return new ItemInputs(item, item, item);
  };

  /**
   * Makes a report over {@link FILE} with some runs recorded.
   *
   * @returns {DiffReport} The report.
   */
  function expectationsReportOf() {
    const report = new DiffReport(Expectations.parse(FILE, 'e.txt'));
    const key    = pairOf('#KeyPair@1 {}');
    const plain  = pairOf('1');
    const hash   = Mode.named('hash');

    report.record(Verdict.IDENTICAL, null, key, hash);
    report.record(Verdict.IDENTICAL, null, key, hash);
    report.record(Verdict.IDENTICAL, null, key, Mode.named('fval1'));
    report.record(Verdict.IDENTICAL, null, plain, hash);
    report.record(new Verdict('explained', 'one + two'), null, plain, hash);
    report.record(new Verdict('explained', 'one'), null, plain, hash);
    report.record(new Verdict('explained', 'hashes'), null, key, hash);

    return report;
  }

  test('reports each expectation in file order, a run several rules explain under each', () => {
    expect(expectationsReportOf().lines(0)).toStrictEqual([
      'runs compared:         7',
      'identical:             4',
      'explained:             3',
      '         2  one',
      '         1  two',
      '         0  stale  (unused)',
      '         1  hashes  (in scope and identical: 2)',
      '         0  never  (in scope and identical: 0; unused)',
      'unused:                2  stale, never',
      'unexplained:           0'
    ]);
  });

  test('lists the unused expectations', () => {
    expect(expectationsReportOf().unused).toStrictEqual(['stale', 'never']);
  });
});

describe('linesOfDifference()', () => {
  test('shows the item, and what each build read where that differs from it', () => {
    const item = new CorpusItem('src', 'fval1', new TextEncoder().encode('a\n'));
    const tree = item.withText('fvj1', new TextEncoder().encode('fvj1:a\n'));
    const mode = Mode.named('fval1');
    const lines = DiffReport.linesOfDifference(new Difference({
      item,
      baselineInput: item,
      treeInput:     tree,
      mode,
      baselineArgs:  mode.argsFor('fval1'),
      treeArgs:      mode.argsFor('fvj1'),
      baseline:      new RunOutcome(0, '1\n', ''),
      tree:          new RunOutcome(0, '2\n', ''),
      className:     'stdout differs'
    }), 1, 1);

    expect(lines.slice(0, 5)).toStrictEqual([
      '-- 1 of 1: src; mode fval1',
      '  input (fval1):',
      '    | a',
      '  tree input (fvj1):',
      '    | fvj1:a'
    ]);
    expect(lines).toContain('  baseline args: --read-format=fval1 --write-format=fval1');
  });
});

describe('textLines()', () => {
  test('shows control characters other than newline and tab as escapes', () => {
    expect(DiffReport.textLines('a\u001b[0m\tb\u0000\n'))
      .toStrictEqual(['    | a\\u{1b}[0m\tb\\u{0}']);
  });

  test('states that a text has no newline at the end', () => {
    expect(DiffReport.textLines('a\nb')).toStrictEqual([
      '    | a', '    | b', '    (no newline at the end)'
    ]);
  });

  test('cuts a long text, stating how much is left out', () => {
    const lines = DiffReport.textLines('x'.repeat(2500));

    expect(lines).toStrictEqual([
      `    | ${'x'.repeat(2000)}`, '    (500 more characters not shown)'
    ]);
  });
});
