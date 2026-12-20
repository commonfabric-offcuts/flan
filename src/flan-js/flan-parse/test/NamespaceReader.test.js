/**
 * Tests the reading of an import source for the reference, from its module,
 * its skeleton, or both, and the skeletons of its classes: the test tooling's
 * `NamespaceReader`, over this package's parser and its AST.
 */

import { FabricFunction, IotaFactory } from '@this/data-model';
import { FlanSyntaxError } from '@this/error';
import { TopLevelBlocks } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { BuiltInClass } from 'flan-tester/reference/BuiltInClass.js';
import { NamespaceReader } from 'flan-tester/reference/NamespaceReader.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** A module's doc comment. */
const DOC = '---\nA module.\n---\n\n';

/** A built-in function, with no arguments. */
const FUNCTION = new FabricFunction(IotaFactory.makeShared('f'), 0, () => null);

/**
 * Writes the export of a function.
 *
 * @param {string} name The function's name.
 * @param {string} [body] Its body.
 * @returns {string} The text.
 */
function declared(name, body = '{ throw #core.DocSkeleton@1 {} }') {
  return `---\nAn ${name}.\n---\nexport fn ${name}() :: void ${body}\n\n`;
}

/**
 * Makes the facts of a final class which has nothing of its own.
 *
 * @param {string} name The class's name.
 * @returns {BuiltInClass} The facts.
 */
function classOf(name) {
  return new BuiltInClass({
    name, superclassName: 'Value', subclassNames: [], isSealed: false,
    isExtendable: false, isConstructable: false, isInPrelude: false,
    methods: new Map(), inherited: []
  });
}

/**
 * Reads an import source.
 *
 * @param {?string} module The module's text, or `null` for none.
 * @param {?string} skeleton The skeleton's, likewise.
 * @param {Array<string>} builtInNames The names of its built-in members, each
 *   a function with no arguments, or, with a capital, a class.
 * @param {object} [classTexts] The texts of its classes' skeletons, by name.
 * @returns {import('flan-tester/reference/ReferenceNamespace.js')
 *   .ReferenceNamespace} The namespace.
 */
function read(module, skeleton, builtInNames, classTexts = {}) {
  const library = {
    FabricFunction, FlanParser, FlanSyntaxError, TopLevelBlocks
  };

  return new NamespaceReader(library, {
    scheme:   'core',
    name:     'n',
    module:   (module === null)
      ? null
      : { sourcePath: 'm.flan', text: module },
    skeleton: (skeleton === null)
      ? null
      : { sourcePath: 's.flan', text: skeleton },
    builtIns: new Map(builtInNames.map(
      (name) => [name, /^[A-Z]/.test(name) ? classOf(name) : FUNCTION])),

    classSkeletons: new Map(Object.entries(classTexts).map(
      ([name, text]) => [name, { sourcePath: `n/${name}.flan`, text }]))
  }).read();
}

/**
 * Gets the problems which an import source is reported with.
 *
 * @param {Parameters<typeof read>} args What {@link read} takes.
 * @returns {ReadonlyArray<string>} The problems.
 */
function problemsOf(...args) {
  try {
    read(...args);
  } catch (e) {
    if (e instanceof ReferenceProblems) {
      return e.problems;
    }

    throw e;
  }

  return [];
}

describe('read()', () => {
  test('reads a module alone', () => {
    const namespace = read(`${DOC}${declared('f', '{}')}`, null, []);

    expect(namespace.isSkeleton).toBe(false);
    expect(namespace.sourcePath).toBe('m.flan');
    expect(namespace.parts).toStrictEqual([namespace]);
  });

  test('reads a skeleton alone', () => {
    const namespace = read(null, `${DOC}${declared('f')}`, ['f']);

    expect(namespace.isSkeleton).toBe(true);
    expect(namespace.sourcePath).toBe('s.flan');
    expect(namespace.parts).toStrictEqual([namespace]);
  });

  test('reads both, with the module\'s doc', () => {
    const namespace =
      read(`${DOC}${declared('f', '{}')}`, declared('g'), ['g']);

    expect(namespace.isSkeleton).toBe(false);
    expect(namespace.doc).toBe('A module.');
    expect(namespace.parts.map(({ sourcePath, exports }) =>
      [sourcePath, exports.map((item) => item.name)]))
      .toStrictEqual([['m.flan', ['f']], ['s.flan', ['g']]]);
  });

  describe('with skeletons of classes', () => {
    const classText = (name, header = 'final class') =>
      `---\nA ${name}.\n---\nexport ${header} ${name} extends Value {}\n`;

    test('reads each class', () => {
      const namespace = read(null, `${DOC}${declared('f')}`,
        ['f', 'D', 'C'], { C: classText('C'), D: classText('D') });

      expect(namespace.classes.map((cls) => [cls.name, cls.sourcePath]))
        .toStrictEqual([['C', 'n/C.flan'], ['D', 'n/D.flan']]);
    });

    test('reads them where there is a module too', () => {
      const namespace = read(`${DOC}${declared('f', '{}')}`, declared('g'),
        ['g', 'C'], { C: classText('C') });

      expect(namespace.classes.map((cls) => cls.name)).toStrictEqual(['C']);
    });

    test('reports each class which has none', () => {
      expect(problemsOf(null, `${DOC}${declared('f')}`,
        ['f', 'D', 'C', 'B'], { C: classText('C') })).toStrictEqual([
        '`core:n`: The class `D` must have a skeleton, `n/D.flan`.',
        '`core:n`: The class `B` must have a skeleton, `n/B.flan`.'
      ]);
    });

    test('reports a source which has none, beside its classes', () => {
      expect(problemsOf(null, null, ['C', 'D'], { C: classText('C') }))
        .toStrictEqual([
          '`core:n`: The source must have a skeleton, `n.flan`.',
          '`core:n`: The class `D` must have a skeleton, `n/D.flan`.'
        ]);
    });

    test('reads one whose doc has sections', () => {
      const doc       = 'A C.\n\n## Syntax\n\nIt is.\n\n### Strings\n\nThey are.';
      const namespace = read(null, `${DOC}// A skeleton.\n`, ['C'],
        { C: `---\n${doc}\n---\nexport final class C extends Value {}\n` });

      expect(namespace.classes[0].doc).toBe(doc);
    });

    test.each`
      what                                   | doc                                | problem
      ${'a heading of level 1'}              | ${'A C.\n\n# Syntax\n\nIt is.'}    | ${'The headings of the doc comment of `C` must be `##`, or `###` within a section which has a `##`.'}
      ${'a first heading of level 3'}        | ${'A C.\n\n### Syntax\n\nIt is.'}  | ${'The headings of the doc comment of `C` must be `##`, or `###` within a section which has a `##`.'}
      ${'a heading which the page has'}      | ${'A C.\n\n## Summary\n\nIt is.'}  | ${'The heading `Summary` of the doc comment has the anchor `#summary`, which another heading of the page has, in `C`.'}
    `('reports $what in its doc', ({ doc, problem }) => {
      expect(problemsOf(null, `${DOC}// A skeleton.\n`, ['C'], {
        C: `---\n${doc}\n---\nexport final class C extends Value {}\n`
      })).toStrictEqual([`\`core:n\`: ${problem}`]);
    });

    test('reports the problems of each, and one of no class', () => {
      expect(problemsOf(null, `${DOC}// A skeleton.\n`, ['C', 'D'], {
        C: classText('C', 'class'), D: 'export class', E: classText('E')
      })).toStrictEqual([
        '`core:n`: The skeleton must declare `C` as `final`.',
        expect.stringMatching(/^n\/D\.flan:1:/),
        '`core:n`: Cannot have a skeleton of the class `E`: it has no such class.'
      ]);
    });
  });

  test.each([
    [
      'a built-in member where there is no skeleton',
      [`${DOC}${declared('f', '{}')}`, null, ['g', 'h']],
      ['`core:n`: The source must have a skeleton, `n.flan`.']
    ],
    [
      'a source which has neither',
      [null, null, ['g', 'h']],
      ['`core:n`: The source must have a skeleton, `n.flan`.']
    ],
    [
      'a built-in member which neither declares',
      [`${DOC}${declared('f', '{}')}`, declared('g'), ['g', 'h']],
      ['`core:n`: The skeleton must declare `h`, which is built in.']
    ],
    [
      'a built-in member which both declare',
      [`${DOC}${declared('f', '{}')}`, declared('f'), ['f']],
      ['`core:n`: Cannot export `f` from the module: it is built in.']
    ],
    [
      'a member of the module\'s which both declare',
      [`${DOC}${declared('f', '{}')}`, `${declared('f')}${declared('g')}`, ['g']],
      ['`core:n`: Cannot declare `f` in a skeleton: it is not built in.']
    ],
    [
      'a doc comment on the skeleton beside a module',
      [`${DOC}${declared('f', '{}')}`, `${DOC}${declared('g')}`, ['g']],
      ['`core:n`: Cannot have a doc comment on the skeleton beside a module: '
        + 'the namespace\'s is the module\'s.']
    ],
    [
      'the problems of each file, a syntax error among them',
      [declared('f', '{}'), 'export fn', ['g']],
      [
        expect.stringMatching(/^s\.flan:1:10: /),
        '`core:n`: No doc comment on the module.'
      ]
    ]
  ])('reports %s', (what_unused, args, problems) => {
    const [module, skeleton, builtInNames] =
      /** @type {Parameters<typeof read>} */ (args);

    expect(problemsOf(module, skeleton, builtInNames)).toStrictEqual(problems);
  });
});
