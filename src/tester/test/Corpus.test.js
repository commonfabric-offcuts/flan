import { Corpus } from 'fabrival-tester/diff/Corpus.js';
import { CorpusItem } from 'fabrival-tester/diff/CorpusItem.js';

const item = (format, text) =>
  new CorpusItem(text, format, new TextEncoder().encode(text));

describe('Corpus', () => {
  test('keeps items in the order added', () => {
    const corpus = new Corpus();

    corpus.add('a', item('fval1', '2'));
    corpus.add('a', item('fval1', '1'));

    expect(corpus.items.map((i) => i.source)).toStrictEqual(['2', '1']);
    expect(corpus.size).toBe(2);
  });

  test('drops an item of the same format and bytes as one already added', () => {
    const corpus = new Corpus();

    expect(corpus.add('a', item('fval1', '1'))).toBe(true);
    expect(corpus.add('b', item('fval1', '1'))).toBe(false);
    expect(corpus.add('b', item('json', '1'))).toBe(true);
    expect(corpus.size).toBe(2);
  });

  test('summarizes what each source contributed', () => {
    const corpus = new Corpus();

    corpus.add('first', item('fval1', '1'));
    corpus.add('first', item('fval1', '2'));
    corpus.add('second', item('fval1', '1'));
    corpus.add('second', item('fval1', '3'));
    corpus.add('second', item('fval1', '2'));
    corpus.add('third', item('fval1', '3'));

    expect(corpus.summaryLines()).toStrictEqual([
      'first: 2 items',
      'second: 1 item (2 duplicates dropped)',
      'third: 0 items (1 duplicate dropped)'
    ]);
  });
});
