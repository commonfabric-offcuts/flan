/**
 * Tests the checks of the constants a declaration skeleton has, against their
 * values: the test tooling's `ConstChecker`, with its `GuardValues`, as its
 * `ModuleReader` uses them, over this package's parser and its AST.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { FabricFunction, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Block, Program, TopLevelBlocks, VarRef } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricGuard } from '@this/std-core';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** The value of a skeleton's constant. */
const VALUE = 'throw #core.DocSkeleton@1 {}';

/** The parts of the library which the reading uses. */
const LIBRARY = {
  Block, FabricFunction, FabricGuard, FabricRecord, FlanParser,
  FlanRuntimeError, ImportSources, Program, TopLevelBlocks, VarRef, Vat
};

/**
 * Gets the problems which a skeleton of a lone constant, `x`, is reported with.
 *
 * @param {string} text Its text, after the module's doc comment.
 * @param {*} value The built-in member, or its FVAL1 text.
 * @returns {ReadonlyArray<string>} The problems, without the source's name.
 */
function problemsOf(text, value) {
  const member = (typeof value === 'string')
    ? Fval1Parser.parseOne(value)
    : value;

  try {
    new ModuleReader(LIBRARY, {
      scheme:       'core',
      name:         'm',
      sourcePath:   'src/m.flan',
      text:         `---\nA module.\n---\n\n${text}`,
      skeletonOf:   new Map([['x', member]])
    }).read();
  } catch (e) {
    if (e instanceof ReferenceProblems) {
      return e.problems.map((problem) => problem.replace(/^`core:m`: /, ''));
    }

    throw e;
  }

  return [];
}

/**
 * Writes the declaration of the constant.
 *
 * @param {string} guard Its guard, with the `::`.
 * @param {string} [doc] What its doc has after the first sentence.
 * @param {string} [value] Its value.
 * @returns {string} The declaration.
 */
function declared(guard, doc = '', value = VALUE) {
  return `---\nAn x.\n\n${doc}\n---\nexport const x ${guard} = ${value}`;
}

describe('the guard', () => {
  /**
   * Gets the problems of the constant with a guard which is a `const`.
   *
   * @param {string} expr The guard's expression, which may use `Mode`.
   * @param {string} value The built-in member, as FVAL1 text.
   * @returns {ReadonlyArray<string>} The problems.
   */
  const problemsOfGuard = (expr, value) => problemsOf(
    'import { arrayOf, oneOf, union } from core:guards\n'
      + 'unused const Unused = union(arrayOf(Int), Int)\n'
      + 'const Mode = oneOf(@a, @b)\n'
      + `const Guard = union(${expr}, Mode)\n${declared(':: Guard')}`,
    value);

  test.each([
    ['Int', '1'], ['Int', '@a'], ['arrayOf(Mode)', '[@a, @b]'],
    ['arrayOf(union(Mode, Int))', '[@a, 1]']
  ])('may be a union of `%s` for `%s`', (expr, value) => {
    expect(problemsOfGuard(expr, value)).toStrictEqual([]);
  });

  test.each([
    ['Int', '"a"', 'String'], ['Int', '@c', 'Symbol'],
    ['arrayOf(Mode)', '[@a, 1]', 'Array']
  ])('is a problem as a union of `%s` for `%s`', (expr, value, className) => {
    expect(problemsOfGuard(expr, value)).toStrictEqual([
      `The guard \`Guard\` of \`x\` must accept the built-in member, which is of class \`${className}\`.`
    ]);
  });

  test('may be a class', () => {
    expect(problemsOf(declared(':: Int'), '1')).toStrictEqual([]);
    expect(problemsOf(declared(':: Value'), '1')).toStrictEqual([]);
    expect(problemsOf(declared(':: String'), '1')).toHaveLength(1);
  });

  test('is a problem where there is none, or it has a `?`', () => {
    const problems =
      ['The constant `x` in a skeleton must have a guard, with no `?`.'];

    expect(problemsOf(declared(''), '1')).toStrictEqual(problems);
    expect(problemsOf(declared(':: ?Int'), '1')).toStrictEqual(problems);
  });

  test('is a problem where it just describes a type', () => {
    expect(problemsOf('import { from } from core:guards\n'
      + `const Callable = from(fn (-) { ${VALUE} })\n${declared(':: Callable')}`,
    '1')).toStrictEqual([
      'The guard `Callable` of `x` must be one which can be asked about the '
        + 'built-in member, and not one which just describes a type.'
    ]);
  });

  test('is one problem where it has no type', () => {
    expect(problemsOf(declared(':: Nope'), '1')).toHaveLength(1);
  });
});

describe('the form', () => {
  test.each([['1'], ['throw #my.Problem@1 {}'], [`{ => ${VALUE} }`]])(
    'is a problem where the value is `%s`', (value) => {
      expect(problemsOf(declared(':: Int', '', value), '1')).toStrictEqual(
        [`The value of \`x\` in a skeleton must be \`${VALUE}\`.`]);
    });

  test('is a problem for a built-in function', () => {
    const f = new FabricFunction(IotaFactory.makeShared('f'), 0, () => null);

    expect(problemsOf(declared(':: Function'), f)).toStrictEqual([
      'Cannot declare `x` as a constant in a skeleton: the built-in member is a function.'
    ]);
  });
});

describe('the fields of a record', () => {
  const value = '{ a: 1, b: { c: "d", e: {} } }';

  test.each([
    ['* `a :: Int`: An a.\n* `b :: Record`: A b.'],
    ['* `b :: Value`: A b.\n* `a :: Int`: An a.\n\n```\nx\n```'],
    ['* `a :: Int`: An a.\n* `b :: Record`: A b.\n  * `c :: String`: A c.\n'
      + '  * `e :: Record`: An e.']
  ])('may be listed as %j', (doc) => {
    expect(problemsOf(declared(':: Record', doc), value)).toStrictEqual([]);
  });

  test.each([
    [
      'no list', '', [
        'The doc of `x` must list the field `a`, which `x` has.',
        'The doc of `x` must list the field `b`, which `x` has.'
      ]
    ],
    [
      'one it does not have',
      '* `a :: Int`: An a.\n* `b :: Record`: A b.\n* `z :: Int`: A z.',
      ['The doc of `x` lists the field `z`, which `x` does not have.']
    ],
    [
      'one of another class', '* `a :: String`: An a.\n* `b :: Record`: A b.',
      ['The doc of `x` gives `x[@a]` the type `String`; it is of class `Int`.']
    ],
    [
      'one with a type which is no class',
      '* `a :: Int | @b`: An a.\n* `b :: Record`: A b.',
      ['The doc of `x` must give `x[@a]` a class of `core:base` as its type; '
        + 'got `Int | @b`.']
    ],
    [
      'a nested list which differs',
      '* `a :: Int`: An a.\n* `b :: Record`: A b.\n  * `c :: Int`: A c.', [
        'The doc of `x` must list the field `e`, which `x[@b]` has.',
        'The doc of `x` gives `x[@b][@c]` the type `Int`; it is of class `String`.'
      ]
    ],
    [
      'an item which is not a field',
      '* `a :: Int`: An a.\n* `b :: Record`: A b.\n* More.',
      ['The doc of `x` has `` * More. `` in a list of fields, where each item '
        + 'must begin with the field\'s key and type.']
    ]
  ])('are a problem with %s', (what_unused, doc, problems) => {
    expect(problemsOf(declared(':: Record', doc), value))
      .toStrictEqual(problems);
  });
});
