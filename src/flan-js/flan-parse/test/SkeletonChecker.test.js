/**
 * Tests the checks of a declaration skeleton for the reference: the test
 * tooling's `SkeletonChecker`, as its `ModuleReader` uses it, over this
 * package's parser and its AST.
 */

import { FabricFunction, FabricInt, IotaFactory } from '@this/data-model';
import { TopLevelBlocks } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** The body of a skeleton's function. */
const BODY = '{ throw #core.DocSkeleton@1 {} }';

/**
 * Makes a built-in function.
 *
 * @param {number} arity How many arguments it requires.
 * @param {...*} rest The constructor's arguments after the body.
 * @returns {FabricFunction} The function.
 */
function functionOf(arity, ...rest) {
  return new FabricFunction(
    IotaFactory.makeShared('f'), arity, () => null, ...rest);
}

/**
 * Reads a skeleton.
 *
 * @param {string} text Its text, after the module's doc comment.
 * @param {object} builtIns The built-in members, by name.
 * @returns {import('flan-tester/reference/ReferenceNamespace.js')
 *   .ReferenceNamespace} The namespace.
 */
function read(text, builtIns) {
  return new ModuleReader({ FabricFunction, FlanParser, TopLevelBlocks }, {
    scheme:       'core',
    name:         'm',
    sourcePath:   'src/m.flan',
    text:         `---\nA module.\n---\n\n${text}`,
    builtInNames: [],
    skeletonOf:   new Map(Object.entries(builtIns))
  }).read();
}

/**
 * Gets the problems which a skeleton is reported with.
 *
 * @param {string} text Its text, after the module's doc comment.
 * @param {object} builtIns The built-in members, by name.
 * @returns {ReadonlyArray<string>} The problems.
 */
function problemsOf(text, builtIns) {
  try {
    read(text, builtIns);
  } catch (e) {
    if (e instanceof ReferenceProblems) {
      return e.problems;
    }

    throw e;
  }

  return [];
}

/**
 * Writes the declaration of a function `f()`, with no result.
 *
 * @param {string} args Its arguments.
 * @param {string} [body] Its body.
 * @returns {string} The declaration.
 */
function declared(args, body = BODY) {
  return `---\nAn f.\n---\nexport fn f(${args}) :: void ${body}`;
}

test('a skeleton which declares what is built in is read', () => {
  const namespace = read(
    'import { union } from core:guards\n'
    + 'const IntOrString = union(Int, String)\n'
    + '---\nAn f.\n\n* args:\n  * x: An x.\n* returns: A y.\n---\n'
    + 'export fn f(unused x :: ?IntOrString) :: Int {\n'
    + '  throw #core.DocSkeleton@1 {}\n}',
    { f: functionOf(0, false, 1) });

  expect(namespace.isSkeleton).toBe(true);
  expect(namespace.exports.map((item) => item.name)).toStrictEqual(['f']);
  expect(/** @type {*} */ (namespace.exports[0]).args[0].type)
    .toBe('Int | String');
});

describe('the arguments', () => {
  test.each([
    ['',                    functionOf(0)],
    ['-, -, ?-',            functionOf(2, false, 1)],
    ['-, ...-',             functionOf(1, true)],
    ['-, ?-, ...-',         functionOf(1, true, 1)],
    ['b: ?-, a: -',         functionOf(0, false, 0,
      [{ key: 'a', opt: false }, { key: 'b', opt: true }])],
    ['a: -, ...: -',        functionOf(0, false, 0,
      [{ key: 'a', opt: false }], true)]
  ])('may be `(%s)` where the function takes them', (args, f) => {
    expect(problemsOf(declared(args), { f })).toStrictEqual([]);
  });

  test.each([
    ['-',        functionOf(2),           '(-)',       '(-, -)'],
    ['-, -',     functionOf(1, false, 1), '(-, -)',    '(-, ?-)'],
    ['-',        functionOf(1, true),     '(-)',       '(-, ...-)'],
    ['-, a: -',  functionOf(1),           '(-, a: -)', '(-)'],
    [
      'a: -',
      functionOf(0, false, 0, [{ key: 'a', opt: true }]),
      '(a: -)',
      '(a: ?-)'
    ],
    ['',         functionOf(0, false, 0, null, true), '()', '(...: -)']
  ])('are a problem as `(%s)` where it takes others', (args, f, has, takes) => {
    expect(problemsOf(declared(args), { f })).toStrictEqual([
      `\`core:m\`: The skeleton declares \`f()\` with the arguments \`${has}\`; `
        + `the built-in function takes \`${takes}\`.`
    ]);
  });
});

describe('problems', () => {
  const f = functionOf(0);

  test.each([
    [
      'a built-in member it does not declare',
      declared(''), { f, g: f },
      'The skeleton must declare `g`, which is built in.'
    ],
    [
      'an export which is not built in',
      declared(''), {},
      'Cannot declare `f` in a skeleton: it is not built in.'
    ],
    [
      'a function which is built in as something else',
      declared(''), { f: FabricInt.from(1) },
      'Cannot declare `f` as a function in a skeleton: the built-in member is not one.'
    ],
    [
      'a constant',
      '---\nAn f.\n---\nexport const f = 1', { f: FabricInt.from(1) },
      'Cannot declare `f` in a skeleton except as a function.'
    ],
    [
      'a function it does not export',
      `unused fn g() => 1\n\n${declared('')}`, { f },
      'Cannot have `g` in a skeleton: what it does not export must be a guard.'
    ],
    [
      'a constant which is no guard',
      `unused const g = [1]\n\n${declared('')}`, { f },
      'Cannot have `g` in a skeleton: what it does not export must be a guard.'
    ],
    [
      'a statement',
      `${declared('')}\nf()`, { f },
      'Cannot have a statement in a skeleton which is not a declaration.'
    ]
  ])('are reported for %s', (what_unused, text, builtIns, problem) => {
    expect(problemsOf(text, builtIns)).toStrictEqual([`\`core:m\`: ${problem}`]);
  });

  test.each([
    ['{}'], ['{ throw #my.Problem@1 {} }'],
    ['{ throw #core.DocSkeleton@1 { x: 1 } }'],
    ['{ [1].length; throw #core.DocSkeleton@1 {} }'],
    ['{ /* Why. */ throw #core.DocSkeleton@1 {} }']
  ])('are reported for the body `%s`', (body) => {
    expect(problemsOf(declared('', body), { f })).toStrictEqual([
      `\`core:m\`: The body of \`f()\` in a skeleton must be \`${BODY}\`.`
    ]);
  });
});
