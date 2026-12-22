import { PageOutline } from 'flan-tester/reference/PageOutline.js';
import { ReferenceFixture } from 'flan-tester/test/ReferenceFixture.js';

const { argOf, classOf, constOf, functionOf, namespaceOf } = ReferenceFixture;

/** A namespace with a module and a skeleton, each of which has some of it. */
const BOTH = namespaceOf({
  exports:  [functionOf('b'), functionOf('F')],
  skeleton: namespaceOf({
    sourcePath: 'src/skel/n.flan', isSkeleton: true, doc: null,
    exports:    [constOf('f'), functionOf('A')]
  })
});

/** A class with a constructor, and methods of either sort. */
const CLASS = classOf('C', [
  functionOf('summary'), functionOf('op /', { args: [argOf('other')] }),
  functionOf('get Alpha')
], {}, { construct: functionOf('constructor') });

/**
 * Lists the sections of an outline which there are, with their entries.
 *
 * @param {PageOutline} outline The outline.
 * @returns {Array<[string, string, ...Array<string>]>} Each section's name, its
 *   anchor, and its entries' anchors.
 */
function sectionsOf(outline) {
  return [
    'Summary', 'Classes', 'Constructor', 'Constants', 'Functions', 'Operators',
    'Methods'
  ].flatMap((name) => {
    const section = outline.section(name);

    return (section === null)
      ? []
      : [[
        name, section.anchor, ...section.entries.map(({ anchor }) => anchor)
      ]];
  });
}

describe('ofNamespace()', () => {
  test('has the constants, and then the functions, each in order', () => {
    const outline = PageOutline.ofNamespace(BOTH);

    expect(outline.title).toBe('coren');
    expect(outline.sourcePaths).toStrictEqual(
      ['src/n.flan', 'src/skel/n.flan']);

    // Two names which differ only in case have anchors which do not.
    expect(sectionsOf(outline)).toStrictEqual([
      ['Summary', 'summary'], ['Constants', 'constants', 'f'],
      ['Functions', 'functions', 'a', 'b', 'f-1']
    ]);
    expect(outline.entries.map(({ item, part }) =>
      [item.name, part.sourcePath])).toStrictEqual([
      ['f', 'src/skel/n.flan'], ['A', 'src/skel/n.flan'], ['b', 'src/n.flan'],
      ['F', 'src/n.flan']
    ]);
  });

  test('has no section which would be empty', () => {
    expect(sectionsOf(PageOutline.ofNamespace(namespaceOf())))
      .toStrictEqual([]);
    expect(sectionsOf(PageOutline.ofNamespace(
      namespaceOf({ classes: [CLASS] })))).toStrictEqual(
      [['Classes', 'classes']]);
  });
});

describe('ofNamespace() of one whose doc has sections', () => {
  test('has them, and checks their anchors', () => {
    const outline = PageOutline.ofNamespace(namespaceOf({
      doc: 'An N.\n\n## The tree\n\n## f()', exports: [functionOf('f')]
    }));

    expect(outline.docHeadings.map(({ anchor }) => anchor))
      .toStrictEqual(['the-tree', 'f']);
    expect([...outline.anchorsOf('src/n.flan')]).toContain('the-tree');
    expect(outline.problems).toStrictEqual(['The heading `f()` of the doc '
      + 'comment has the anchor `#f`, which another heading of the page has']);
  });
});

describe('ofClass()', () => {
  test('has the sections of its doc, and checks their anchors', () => {
    const doc     = 'A C.\n\n## Syntax\n\n### `x` form\n\n## Alpha\n\n## References';
    const outline = PageOutline.ofClass(classOf('C', [functionOf('get Alpha')],
      {}, { doc }));

    expect(outline.docHeadings.map(({ level, anchor }) => [level, anchor]))
      .toStrictEqual([[2, 'syntax'], [3, 'x-form'], [2, 'alpha'], [2, 'references']]);
    expect([...outline.anchorsOf(CLASS.sourcePath)]).toContain('x-form');
    expect(outline.problems).toStrictEqual(['The heading `Alpha` of the doc '
      + 'comment has the anchor `#alpha`, which another heading of the page has']);
  });

  test('has the operators, and then the other methods, each in order', () => {
    const outline = PageOutline.ofClass(CLASS);

    expect(outline.title).toBe('c');
    expect(sectionsOf(outline)).toStrictEqual([
      ['Summary', 'summary'], ['Constructor', 'constructor'],
      ['Operators', 'operators', 'division-operator-x--y'],
      ['Methods', 'methods', 'alpha', 'summary-1']
    ]);
  });

  test('has no section which would be empty, but for the summary', () => {
    expect(sectionsOf(PageOutline.ofClass(classOf('D'))))
      .toStrictEqual([['Summary', 'summary']]);
  });
});

test('allOf() has a namespace\'s page before its classes\'', () => {
  const outlines =
    PageOutline.allOf([namespaceOf({ classes: [CLASS] }), BOTH]);

  expect(outlines.map(({ title }) => title))
    .toStrictEqual(['coren', 'c', 'coren']);
});

test('sectionAnchors has the page\'s own sections, in order', () => {
  expect(PageOutline.ofNamespace(BOTH).sectionAnchors).toStrictEqual([
    { name: 'Summary', anchor: 'summary' },
    { name: 'Constants', anchor: 'constants' },
    { name: 'Functions', anchor: 'functions' }
  ]);
});

describe('anchorsOf()', () => {
  test('has the entries of just what the file declares', () => {
    const outline = PageOutline.ofNamespace(BOTH);

    expect([...outline.anchorsOf('src/n.flan')]).toStrictEqual(
      ['coren', 'summary', 'constants', 'functions', 'b', 'f-1']);
    expect([...outline.anchorsOf('src/skel/n.flan')]).toStrictEqual(
      ['coren', 'summary', 'constants', 'functions', 'f', 'a']);
  });
});
