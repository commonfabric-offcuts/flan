import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DocNode } from 'flan-tester/site/DocNode.js';
import { StyleDemo } from 'flan-tester/site/StyleDemo.js';

/** The project directory, whose `out/flan-js/` has the built `fvi`. */
const PROJECT_DIR =
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

/**
 * Makes a paragraph of a link to a file, with things after it.
 *
 * @param {string} path The file's path.
 * @param {?string} [anchor] The link's anchor.
 * @param {Array<DocNode>} [rest] What follows the link.
 * @returns {DocNode} The paragraph.
 */
function paragraphOf(path, anchor = null, rest = []) {
  return new DocNode('paragraph', {}, [
    new DocNode('link', { path, anchor }, [DocNode.text('a demo')]), ...rest
  ]);
}

describe('pathOf()', () => {
  test('is the path of the demo which a paragraph of just a link is', () => {
    expect(StyleDemo.pathOf(paragraphOf('docs/manual/a/b.fval')))
      .toBe('docs/manual/a/b.fval');
    expect(StyleDemo.pathOf(paragraphOf('docs/manual/c.flan')))
      .toBe('docs/manual/c.flan');
  });

  test.each`
    what                            | block
    ${'a file not in the manual'}   | ${paragraphOf('src/x.flan')}
    ${'a file which is no demo'}    | ${paragraphOf('docs/manual/x.md')}
    ${'a link with an anchor'}      | ${paragraphOf('docs/manual/x.fval', 'y')}
    ${'a paragraph with more in it'} | ${paragraphOf('docs/manual/x.fval', null, [DocNode.text('.')])}
    ${'a page\'s link'}             | ${new DocNode('paragraph', {}, [new DocNode('link', { page: 'x.html', anchor: null }, [])])}
  `('is `null` for $what', ({ block }) => {
    expect(StyleDemo.pathOf(block)).toBeNull();
  });
});

describe('blocksOf()', () => {
  test('shows a program\'s value in each default palette', () => {
    const blocks = StyleDemo.blocksOf(
      PROJECT_DIR, 'docs/manual/runtime/style-demo-debug.flan');

    expect(blocks.map((block) => [block.type, block.get('caption'),
      block.get('background'), block.get('foreground')])).toStrictEqual([
      ['styledText', 'The default light palette.', '#f4f4f4', '#000000'],
      ['styledText', 'The default dark palette.', '#1e1e1e', '#e5e5e5']
    ]);
    expect(blocks[0].get('text').startsWith('\x1b[48;2;244;244;244m{'))
      .toBe(true);
    expect(blocks[1].get('text').startsWith('\x1b[48;2;30;30;30m{'))
      .toBe(true);
  });

  test('is an error for a file which `fvi` does not take', () => {
    expect(() => StyleDemo.blocksOf(PROJECT_DIR, 'docs/manual/nope.fval'))
      .toThrow(/^docs\/manual\/nope\.fval: The style demo, which `fvi` does not take: /);
  });
});
