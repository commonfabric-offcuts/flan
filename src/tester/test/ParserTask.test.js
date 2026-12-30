import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { ParserTask } from 'flan-tester/flan-parser/ParserTask.js';

/**
 * Makes a task.
 *
 * @param {number} size The size of its text.
 * @param {string} [form] Its form.
 * @returns {ParserTask} The task.
 */
const task = (size, form = 'program') => new ParserTask(
  new CorpusItem('made', 'flan', new Uint8Array(size)), form);

describe('ParserTask', () => {
  test('has the text, the form, and the size', () => {
    const got = task(12, 'module');

    expect(got.item.source).toBe('made');
    expect(got.form).toBe('module');
    expect(got.size).toBe(12);
  });

  describe('batchesOf()', () => {
    test('makes batches of one form each, with every task in one', () => {
      const tasks = Array.from({ length: 40 },
        (_unused, i) => task(i, ParserTask.FORMS[i % 4]));
      const got   = ParserTask.batchesOf(tasks, 3);

      expect(got.length).toBe(12);
      expect(new Set(got.flat())).toStrictEqual(new Set(tasks));
      expect(got.flat().length).toBe(40);

      for (const batch of got) {
        expect(new Set(batch.map((t) => t.form)).size).toBe(1);
      }
    });

    test('makes batches of about the same size, the largest first', () => {
      const tasks = [50000, 10000, 10000, 10000, 10000, 10000].map(
        (size) => task(size));
      const got   = ParserTask.batchesOf(tasks, 2);

      expect(got.map((b) => b.map((t) => t.size))).toStrictEqual(
        [[10000, 10000, 10000, 10000, 10000], [50000]]);
    });

    test('makes no empty batch', () => {
      expect(ParserTask.batchesOf([], 4)).toStrictEqual([]);
      expect(ParserTask.batchesOf([task(1)], 4).length).toBe(1);
    });
  });
});
