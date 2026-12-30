import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { ParserResult } from 'flan-tester/flan-parser/ParserResult.js';
import { ParserTask } from 'flan-tester/flan-parser/ParserTask.js';

const task = new ParserTask(
  new CorpusItem('made', 'flan', new Uint8Array(1)), 'program');

describe('ParserResult', () => {
  test.each([
    ['same', false],
    ['refused by both', false],
    ['not compared', false],
    ['different', true],
    ['accepted', true],
    ['refused otherwise', true],
    ['stopped', true]
  ])('states whether the end `%s` is a problem', (end, isProblem) => {
    expect(new ParserResult(task, end).isProblem).toBe(isProblem);
  });

  test('does not take another end', () => {
    expect(() => new ParserResult(task, 'florp')).toThrow(/florp/);
  });

  describe('resultsIn()', () => {
    const other = new ParserTask(task.item, 'module');
    const tasks = new Map([[3, task], [12, other]]);

    test('reads a line for each text', () => {
      const got = ParserResult.resultsIn(
        '3.flan: same\n12.flan: different: 1:2, at .body: 1, and 2\n', tasks);

      expect(got.size).toBe(2);
      expect(got.get(task)?.end).toBe('same');
      expect(got.get(task)?.why).toBe('');
      expect(got.get(other)?.end).toBe('different');
      expect(got.get(other)?.why).toBe('1:2, at .body: 1, and 2');
    });

    test('passes over other lines, and texts which are not among the tasks', () => {
      const got = ParserResult.resultsIn(
        '2 files\n4.flan: same\n3.flan: florp\n1 refused by both\n\n', tasks);

      expect(got.size).toBe(0);
    });
  });
});
