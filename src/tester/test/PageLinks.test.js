import { PageLinks } from 'flan-tester/reference/PageLinks.js';

/** Links with a page for each of two modules. */
const LINKS = new PageLinks(new Map([
  ['src/sys/core/a.flan', 'docs/ref/core/a.md'],
  ['src/sys/b.flan', 'docs/ref/sys/b.md']
]));

/**
 * Rewrites one link in the doc of `src/sys/core/a.flan`.
 *
 * @param {string} destination The destination.
 * @param {string} [page] The page it is for; by default, the module's own.
 * @returns {string} The destination as rewritten.
 */
function rewritten(destination, page = 'docs/ref/core/a.md') {
  const text =
    LINKS.rewrite(`[x](${destination})`, 'src/sys/core/a.flan', page);

  return text.slice('[x]('.length, -1);
}

describe('rewrite()', () => {
  test('makes a link to a file relative to the page', () => {
    expect(rewritten('../../../docs/man/x.md#y')).toBe('../../man/x.md#y');
    expect(rewritten('./other.txt')).toBe('../../../src/sys/core/other.txt');
  });

  test('makes a link to a module one to its page', () => {
    expect(rewritten('../b.flan')).toBe('../sys/b.md');
    expect(rewritten('../b.flan#f')).toBe('../sys/b.md#f');
    expect(rewritten('./a.flan#f')).toBe('#f');
    expect(rewritten('./a.flan')).toBe('./a.md');
  });

  test('takes an anchor alone as one of the module\'s page', () => {
    expect(rewritten('#f')).toBe('#f');
    expect(rewritten('#f', 'docs/ref/README.md')).toBe('./core/a.md#f');
  });

  test.each([['https://example.com/x#y'], ['mailto:x@example.com'], ['/x']])(
    'leaves %s as it is', (destination) => {
      expect(rewritten(destination)).toBe(destination);
    });

  test('changes nothing but links', () => {
    const text = [
      'See `[a](./a.flan)`, and [the', 'b](../b.flan), and [c][d].', '',
      '```', '[e](../b.flan)', '```', '', 'And ![f](../b.flan "F").'
    ].join('\n');

    expect(LINKS.rewrite(text, 'src/sys/core/a.flan', 'docs/ref/core/a.md'))
      .toBe([
        'See `[a](./a.flan)`, and [the', 'b](../sys/b.md), and [c][d].', '',
        '```', '[e](../b.flan)', '```', '', 'And ![f](../sys/b.md "F").'
      ].join('\n'));
  });
});
