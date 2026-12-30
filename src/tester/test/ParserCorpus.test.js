import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { ParserCorpus } from 'flan-tester/flan-parser/ParserCorpus.js';
import { ParserTask } from 'flan-tester/flan-parser/ParserTask.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const item    = (source, text) =>
  new CorpusItem(source, 'flan', encoder.encode(text));
const textsOf = (items) => items.map((i) => decoder.decode(i.bytes));

describe('ParserCorpus', () => {
  test('has the files, and the programs of the conformance suite, once each', () => {
    const cases = CaseFile.parseAll([{
      path: 'flan/a/a-b.case.txt',
      text: `
#
# A fixture.
#

program.flan:
=> 1
--

$ flan program.flan
1
--

$ flan --eval '1 +'
--
stderr:
(program):1:4: Expected an expression.
--
exit 1

$ flan --eval '=> 5'
5
--
`
    }], () => new Uint8Array(0));
    const got   = ParserCorpus.ofRepository(
      [item('src/a.flan', '=> 5'), item('src/b.flan', 'x')], cases);

    expect(textsOf(got)).toStrictEqual(['=> 5', 'x', '=> 1\n', '1 +']);
  });

  describe('made()', () => {
    const repository = [
      item('a', 'const abc = 1\n=> abc'), item('b', 'x'.repeat(30000))
    ];

    test('makes the same texts from the same seed, and others from another', () => {
      const texts = (seed) =>
        textsOf(ParserCorpus.made(repository, seed, 3));

      expect(texts(5)).toStrictEqual(texts(5));
      expect(texts(5)).not.toStrictEqual(texts(6));
    });

    test('makes changed programs, and texts of the generators', () => {
      const got     = ParserCorpus.made(repository, 1, 5);
      const sources = new Set(got.map((i) => i.source));

      expect(sources.has('a, changed')).toBe(true);
      expect(sources.has('generated malformed-programs #5')).toBe(true);
      expect(sources.has('generated ints #5')).toBe(true);
    });

    test('leaves out texts which are too long, and those which are not Flan', () => {
      const got = ParserCorpus.made(repository, 1, 5);

      expect(got.filter((i) => i.bytes.length > 20000)).toStrictEqual([]);
      expect(got.filter((i) => i.source.startsWith('b,'))).toStrictEqual([]);
      expect(got.filter((i) => i.format === 'json')).toStrictEqual([]);
    });

    test('has each file of a generated project by itself', () => {
      const got = ParserCorpus.made(repository, 1, 5)
        .filter((i) => i.source.startsWith('generated modules #5: '));

      expect(got.length).toBeGreaterThan(1);
      expect(textsOf(got).filter((t) => t.startsWith('=== ')))
        .toStrictEqual([]);
    });
  });

  test('makes a task of each text in every form', () => {
    const [a, b] = [item('a', '1'), item('b', '2')];
    const got    = ParserCorpus.tasksInEveryForm([a, b]);

    expect(got.map((t) => [t.item, t.form])).toStrictEqual([
      ...ParserTask.FORMS.map((form) => [a, form]),
      ...ParserTask.FORMS.map((form) => [b, form])
    ]);
  });

  test('makes a task of each text in one form, by turns', () => {
    const items = ['1', '2', '3', '4', '5'].map((text) => item(text, text));
    const got   = ParserCorpus.tasksByTurns(items);

    expect(got.map((t) => t.item)).toStrictEqual(items);
    expect(got.map((t) => t.form))
      .toStrictEqual([...ParserTask.FORMS, ParserTask.FORMS[0]]);
  });
});
