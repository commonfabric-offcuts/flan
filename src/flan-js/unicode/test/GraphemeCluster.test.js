import { GraphemeCluster } from '@this/unicode';
import { GRAPHEME_BREAK_TESTS } from 'flan-tester/unicode/generated/breakTests.js';

/**
 * Divides a text into its grapheme clusters.
 *
 * @param {string} text The text.
 * @returns {Array<string>} The clusters.
 */
function clustersOf(text) {
  const result = [];

  for (let at = 0; at < text.length; /*at*/) {
    const end = GraphemeCluster.endAt(text, at);

    result.push(text.slice(at, end));
    at = end;
  }

  return result;
}

describe('endAt()', () => {
  test('passes Unicode\'s own test', () => {
    const failures = GRAPHEME_BREAK_TESTS.filter((clusters) =>
      clustersOf(clusters.join('')).join('÷') !== clusters.join('÷'));

    expect(GRAPHEME_BREAK_TESTS.length).toBeGreaterThan(800);
    expect(failures).toStrictEqual([]);
  });

  test.each`
    label                                  | clusters
    ${'letters'}                           | ${['a', 'b']}
    ${'a line break'}                      | ${['a', '\r\n', '\n', '\r']}
    ${'marks on a letter'}                 | ${['e\u0301\u0302', 'x']}
    ${'an odd number of flags\' halves'}   | ${['\u{1f1e6}\u{1f1e7}', '\u{1f1e8}\u{1f1e9}', '\u{1f1ea}']}
    ${'flags\' halves apart'}              | ${['\u{1f1e6}\u0301', '\u{1f1e7}\u{1f1e8}']}
    ${'an emoji joined of four'}           | ${['\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}', 'a']}
    ${'emoji with a joiner too many'}      | ${['\u{1f468}\u200d\u200d', '\u{1f469}']}
    ${'an unpaired surrogate'}             | ${['a', '\ud800', '\ud800', 'b']}
    ${'a mark on an unpaired surrogate'}   | ${['\ud800\u0301', 'a']}
    ${'a surrogate amid what attaches'}    | ${['\u0d4e\ud800\u0e33', 'a']}
  `('divides $label', ({ clusters }) => {
    expect(clustersOf(clusters.join(''))).toStrictEqual(clusters);
  });

  test('takes a cluster as long as there is', () => {
    const text = `a${'\u0301'.repeat(100_000)}`;

    expect(GraphemeCluster.endAt(`${text}b`, 0)).toBe(text.length);
  });
});
