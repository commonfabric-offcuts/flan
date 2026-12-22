import { ClusterWalker } from '#p/ClusterWalker';

/**
 * Walks a text.
 *
 * @param {string} text The text.
 * @returns {Array<string>} Its clusters.
 */
function clustersOf(text) {
  const walker = new ClusterWalker(text);
  const result = [];

  for (let c = walker.next(); c !== null; c = walker.next()) {
    result.push(c);
  }

  expect(walker.next()).toBeNull();
  return result;
}

describe('next()', () => {
  test.each`
    label                                  | clusters
    ${'an empty text'}                     | ${[]}
    ${'letters and marks'}                 | ${['a', 'e\u0301', '\r\n', '\u6f22']}
    ${'a modified emoji'}                  | ${['\u{1f44d}\u{1f3fd}', 'a']}
    ${'one with a selector'}               | ${['\u270c\ufe0f\u{1f3fd}', 'a']}
    ${'one in a joined emoji'}             | ${['\u{1f469}\u{1f3fd}\u200d\u{1f680}', 'a']}
    ${'a skin tone alone'}                 | ${['\u{1f3fd}']}
    ${'a skin tone after a letter'}        | ${['a', '\u{1f3fd}', 'b']}
    ${'one after a letter and a mark'}     | ${['e\u0301', '\u{1f3fd}\u0301', 'b']}
    ${'one after an emoji with no skin'}   | ${['\u{1f600}', '\u{1f3fd}']}
    ${'one after a mark on a base'}        | ${['\u270c\u0301', '\u{1f3fd}']}
    ${'one after two selectors'}           | ${['\u270c\ufe0f\ufe0f', '\u{1f3fd}']}
    ${'two after a base'}                  | ${['\u{1f44d}\u{1f3fd}', '\u{1f3fd}']}
    ${'three with no base'}                | ${['\u{1f3fb}', '\u{1f3fc}', '\u{1f3fd}']}
  `('divides $label', ({ clusters }) => {
    expect(clustersOf(clusters.join(''))).toStrictEqual(clusters);
  });

  test('walks a long run of skin tones', () => {
    expect(clustersOf('\u{1f3fd}'.repeat(50_000))).toHaveLength(50_000);
  });
});
