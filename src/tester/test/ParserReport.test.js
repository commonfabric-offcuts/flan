import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { ParserReport } from 'flan-tester/flan-parser/ParserReport.js';
import { ParserResult } from 'flan-tester/flan-parser/ParserResult.js';
import { ParserTask } from 'flan-tester/flan-parser/ParserTask.js';

const item   = (source, text) =>
  new CorpusItem(source, 'flan', new TextEncoder().encode(text));
const result = (text, form, end, why = '') =>
  new ParserResult(new ParserTask(text, form), end, why);

describe('ParserReport', () => {
  test('counts the ends by form', () => {
    const a      = item('a', '1');
    const b      = item('b', '2');
    const report = new ParserReport([
      result(a, 'program', 'same'), result(b, 'program', 'same'),
      result(a, 'module', 'refused by both'), result(b, 'module', 'same'),
      result(b, 'expression', 'not compared')
    ]);

    expect(report.problemCount).toBe(0);
    expect(report.sameCount).toBe(3);
    expect(report.lines()).toStrictEqual([
      'program:    2 same',
      'module:     1 same, 1 refused by both',
      'expression: 1 not compared'
    ]);
  });

  test('shows the texts with problems, the shortest first, each once', () => {
    const long   = item('long.flan', 'const a = 1\n=> a\n');
    const short  = item('short.flan', 'a');
    const report = new ParserReport([
      result(long, 'program', 'different', '2:1, at .body: 1, and 2'),
      result(long, 'topLevel', 'different', '2:1, at .body: 1, and 2'),
      result(long, 'module', 'accepted', 'why'),
      result(short, 'program', 'stopped', 'an error')
    ]);

    expect(report.problemCount).toBe(4);
    expect(report.lines().slice(3)).toStrictEqual([
      '',
      '== short.flan',
      '  | a',
      'program: stopped: an error',
      '',
      '== long.flan',
      '  | const a = 1',
      '  | => a',
      'program, topLevel: different: 2:1, at .body: 1, and 2',
      'module: accepted: why'
    ]);
  });

  test('shows only the beginning of a long text', () => {
    const lines = new ParserReport([
      result(item('a', 'x\n'.repeat(100)), 'program', 'accepted', 'why')
    ]).lines();

    expect(lines.filter((l) => l === '  | x').length).toBe(30);
    expect(lines).toContain('  (70 more lines)');
  });

  test('shows only the first ten texts, and counts the rest', () => {
    const lines = new ParserReport(Array.from({ length: 13 }, (_unused, i) =>
      result(item(`t${i}`, 'x'.repeat(i + 1)), 'program', 'accepted'))).lines();

    expect(lines.filter((l) => l.startsWith('== ')).length).toBe(10);
    expect(lines.at(-1)).toBe('And 3 more text(s), each at least as long.');
  });
});
