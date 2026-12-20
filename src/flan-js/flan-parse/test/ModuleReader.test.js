/**
 * Tests the reading of a system Flan module for the reference: the test
 * tooling's `ModuleReader`, with its `GuardTypes`, over this package's parser
 * and its AST.
 */

import { FabricFunction } from '@this/data-model';
import { TopLevelBlocks } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { ReferenceConst } from 'flan-tester/reference/ReferenceConst.js';
import { ReferenceFunction } from 'flan-tester/reference/ReferenceFunction.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** The doc comment of a module. */
const MODULE_DOC = '---\nA module.\n---\n\n';

/**
 * Reads a module.
 *
 * @param {string} text Its text.
 * @returns {import('flan-tester/reference/ReferenceNamespace.js')
 *   .ReferenceNamespace} The namespace.
 */
function read(text) {
  return new ModuleReader({ FabricFunction, FlanParser, TopLevelBlocks }, {
    scheme:       'core',
    name:         'm',
    sourcePath:   'src/m.flan',
    text,
    builtInNames: ['z', 'y']
  }).read();
}

/**
 * Reads a module with a doc comment, and gets its lone export.
 *
 * @param {string} text The module's text after its doc comment.
 * @returns {*} The export.
 */
function exportOf(text) {
  const { exports } = read(`${MODULE_DOC}${text}`);

  expect(exports.length).toBe(1);

  return exports[0];
}

/**
 * Gets the problems which a module is reported with.
 *
 * @param {string} text Its text.
 * @returns {ReadonlyArray<string>} The problems.
 */
function problemsOf(text) {
  try {
    read(text);
  } catch (e) {
    if (e instanceof ReferenceProblems) {
      return e.problems;
    }

    throw e;
  }

  return [];
}

/**
 * Gets the type of a constant which a guard is given to.
 *
 * @param {string} expr The guard's expression.
 * @returns {?string} The type.
 */
function typeOf(expr) {
  return exportOf('import { arrayOf, exact, from, oneOf, union } from core:guards\n'
    + `unused const all = [arrayOf, exact, from, oneOf, union]\n`
    + 'const Inner = oneOf(@a, 1)\n'
    + `const Guard = ${expr}\n`
    + 'unused const inner :: Inner = 1\n'
    + '---\nAn x.\n---\nexport const x :: Guard = 1').type;
}

describe('read()', () => {
  test('reads the namespace', () => {
    const namespace = read('---\nA module.\n\nMore.\n---\n\n'
      + '---\nAn f.\n---\nexport fn f() :: void {}\n'
      + 'const hidden = 1\n'
      + '---\nA c.\n---\nexport const c = hidden');

    expect(namespace.source).toBe('core:m');
    expect(namespace.sourcePath).toBe('src/m.flan');
    expect(namespace.doc).toBe('A module.\n\nMore.');
    expect(namespace.exports.map((item) => item.name)).toStrictEqual(['f', 'c']);
    expect(namespace.builtInNames).toStrictEqual(['y', 'z']);
    expect(namespace.isSkeleton).toBe(false);
  });

  test('reads a function, and its arguments of every kind', () => {
    const item = exportOf('---\nAn f.\n\n* args:\n  * a: An a.\n  * b: A b.\n'
      + '  * c: A c.\n  * d: A d.\n  * e: An e,\n    over lines.\n'
      + '* returns: A result.\n---\n'
      + 'export fn f(unused a :: Int, -, unused b :: ?String, unused ...c, '
      + 'unused k: ?d, unused ...: e) :: ?Int => ?void');

    expect(item).toBeInstanceOf(ReferenceFunction);
    expect(item.doc).toBe('An f.');
    expect(item.resultType).toBe('Int');
    expect(item.resultIsOptional).toBe(true);
    expect(item.resultDoc).toBe('A result.');
    expect(item.args.map((a) =>
      [a.name, a.kind, a.key, a.type, a.isOptional, a.doc])).toStrictEqual([
      ['a', 'required', null, 'Int', false, 'An a.'],
      [null, 'required', null, null, false, null],
      ['b', 'opt', null, 'String', true, 'A b.'],
      ['c', 'rest', null, null, false, 'A c.'],
      ['d', 'optKeyword', 'k', null, true, 'A d.'],
      ['e', 'keywordRest', null, null, false, 'An e,\nover lines.']
    ]);
  });

  test('reads a constant', () => {
    const item = exportOf('---\nAn x.\n---\nexport const x :: ?Int = 1');

    expect(item).toBeInstanceOf(ReferenceConst);
    expect([item.name, item.type, item.isOptional, item.doc])
      .toStrictEqual(['x', 'Int', true, 'An x.']);
  });

  test('names an imported class by its own name', () => {
    expect(exportOf('import { Class: C } from core:base\n'
      + '---\nAn x.\n---\nexport const x :: C = Int').type).toBe('Class');
  });
});

describe('a guard which is a `const` of the module', () => {
  test.each([
    ['union(Int, exact(@none))', 'Int | @none'],
    ['oneOf(@light, "é", 1, true)', '@light | "é" | 1 | true'],
    ['union(Inner, Int, Inner)', '@a | 1 | Int'],
    ['arrayOf(Int, name: @Ints)', '[...Int]'],
    ['arrayOf(Inner)', '[...(@a | 1)]'],
    ['Int', 'Int']
  ])('is the type which `%s` stands for', (expr, type) => {
    expect(typeOf(expr)).toBe(type);
  });

  test.each([
    ['from(fn (-) => true)'], ['oneOf(...[1, 2])'], ['exact(1 + 1)'],
    ['union(Int, [Int][0])']
  ])('is a problem where it is `%s`', (expr) => {
    expect(() => typeOf(expr))
      .toThrow(/Cannot write the guard `Guard` of `x` as a type/);
  });
});

describe('problems', () => {
  test.each([
    [
      'a module with no doc comment',
      '---\nAn x.\n---\nexport const x = 1',
      'No doc comment on the module.'
    ],
    [
      'a constant with none',
      `${MODULE_DOC}export const x = 1`,
      'No doc comment on `x`.'
    ],
    [
      'a function with none but its section',
      `${MODULE_DOC}---\n* returns: An r.\n---\nexport fn f() :: Int => 1`,
      'No doc comment on `f()`.'
    ],
    [
      'an argument with no doc',
      `${MODULE_DOC}---\nAn f.\n---\nexport fn f(unused a) :: void {}`,
      'No doc of the argument `a` of `f()`.'
    ],
    [
      'a result with no doc',
      `${MODULE_DOC}---\nAn f.\n---\nexport fn f() :: Int => 1`,
      'No doc of the result of `f()`.'
    ],
    [
      'a result with no guard and no doc',
      `${MODULE_DOC}---\nAn f.\n---\nexport fn f() => 1`,
      'No doc of the result of `f()`.'
    ],
    [
      'a doc comment which begins with no sentence',
      `${MODULE_DOC}---\nAn x\n---\nexport const x = 1`,
      'The doc comment of `x` must begin with a sentence, which the summaries use.'
    ],
    [
      'a doc comment with a heading',
      `${MODULE_DOC}---\nAn x.\n\n# Y\n---\nexport const x = 1`,
      'The doc comment of `x` cannot have a heading, since a page\'s headings are its entries.'
    ],
    [
      'a class',
      `${MODULE_DOC}---\nA C.\n---\nexport class C {}`,
      'Cannot document `C`, a `class`: the reference has entries for functions and constants only.'
    ]
  ])('are reported for %s', (what_unused, text, problem) => {
    expect(problemsOf(text)).toStrictEqual([`\`core:m\`: ${problem}`]);
  });

  test('are reported all together', () => {
    expect(problemsOf('export const x = 1\nexport fn f(unused a) :: Int => 1'))
      .toHaveLength(5);
  });

  test('do not include a result which may be nothing', () => {
    expect(problemsOf(`${MODULE_DOC}---\nAn f.\n---\nexport fn f() {}`))
      .toStrictEqual([]);
  });
});
