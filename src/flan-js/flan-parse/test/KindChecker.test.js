/**
 * Tests the checks and the reading of the methods which a constant of a
 * declaration skeleton has beyond those of its class: the test tooling's
 * `KindChecker`, as its `ModuleReader` uses it, over this package's parser and
 * its AST.
 */

import { FabricFunction, FabricInt, FabricRecord } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { Block, Program, TopLevelBlocks, VarRef } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricGuard } from '@this/std-core';
import { BuiltInValue } from 'flan-tester/reference/BuiltInValue.js';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** The parts of the library which the reading uses. */
const LIBRARY = {
  Block, FabricFunction, FabricGuard, FabricRecord, FlanParser,
  FlanRuntimeError, ImportSources, Program, TopLevelBlocks, VarRef, Vat
};

/** The value of a skeleton's constant. */
const VALUE = 'throw #core.DocSkeleton@1 {}';

/** The body of a skeleton's method. */
const BODY = `{ ${VALUE} }`;

/** The arguments of a method which takes none. */
const NO_ARGS = Object.freeze({
  arity: 0, optCount: 0, hasRest: false, keywords: [], hasKeywordRest: false
});

/** The method `f()`. */
const F = `---\nAn f.\n\n\`\`\`console\n$ x\n\`\`\`\n---\npublic f() :: void ${BODY}`;

/**
 * Makes a built-in member, the value `1`, with methods of its own.
 *
 * @param {object} [methods] The arguments of each, by name.
 * @returns {BuiltInValue} The member.
 */
function valueOf(methods = { f: NO_ARGS }) {
  return new BuiltInValue({
    value:     FabricInt.from(1),
    className: 'Int',
    methods:   new Map(Object.entries(methods)),
    inherited: [{ className: 'Int', methodNames: ['toFloat'] }]
  });
}

/**
 * Writes a kind, `K`, of the class `Int`.
 *
 * @param {string} [members] Its members.
 * @param {string} [header] What is before them.
 * @returns {string} The declaration.
 */
function kindOf(members = F, header = 'final class K extends Int') {
  return `---\nA kind.\n---\n${header} {\n${members}\n}\n\n`;
}

/**
 * Writes a constant.
 *
 * @param {string} name Its name.
 * @param {string} [guard] Its guard.
 * @param {string} [value] Its value.
 * @returns {string} The declaration.
 */
function constOf(name, guard = 'K', value = VALUE) {
  return `---\nAn ${name}.\n---\nexport const ${name} :: ${guard} = ${value}\n\n`;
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
  return new ModuleReader(LIBRARY, {
    scheme:     'core',
    name:       'm',
    sourcePath: 'src/m.flan',
    text:       `---\nA module.\n---\n\n${text}`,
    skeletonOf: new Map(Object.entries(builtIns))
  }).read();
}

test('a kind is read, with its constants, which have the class it extends', () => {
  const { kinds, exports } = read(
    `${kindOf()}${constOf('x')}${constOf('y', 'Int')}${constOf('z')}`,
    { x: valueOf(), y: FabricInt.from(2), z: valueOf() });

  expect(kinds.length).toBe(1);
  expect(kinds[0].constantNames).toStrictEqual(['x', 'z']);
  expect(kinds[0].doc).toBe('A kind.');
  expect(kinds[0].methods.map((m) => m.name)).toStrictEqual(['f']);
  expect(exports.map((item) => /** @type {*} */ (item).type))
    .toStrictEqual(['Int', 'Int', 'Int']);
});

test('a constant may have a guard made from others beside a kind', () => {
  const text = 'import { union } from core:guards\n'
    + `const G = union(Int, String)\n${kindOf()}${constOf('x')}${constOf('y', 'G')}`;

  expect(read(text, { x: valueOf(), y: FabricInt.from(2) }).kinds.length)
    .toBe(1);
});

describe('problems', () => {
  const x = valueOf();

  test.each([
    [
      'a constant with another guard', constOf('x', 'Int'), { x },
      [
        'The guard of `x` in a skeleton must be a class which the skeleton '
          + 'declares, under `Int`, with the methods it has beyond that one\'s: '
          + '`f`'
      ]
    ],
    [
      'a constant with no methods of its own',
      `${kindOf()}${constOf('x')}${constOf('y')}`, { x, y: FabricInt.from(2) },
      [
        'Cannot have the class `K` as the guard of `y` in a skeleton: the '
          + 'built-in member has no methods beyond those of its class, `Int`'
      ]
    ],
    [
      'a kind of no constant', `${kindOf().replace('final', 'unused final')}${
        constOf('y', 'Int')}`, { y: FabricInt.from(2) },
      ['Cannot have the class `K` in a skeleton: it is the guard of no constant']
    ],
    [
      'a guard with a `?`', `${kindOf()}${constOf('x', '?K')}`, { x },
      ['The constant `x` in a skeleton must have a guard, with no `?`']
    ],
    [
      'another value', `${kindOf()}${constOf('x', 'K', '1')}`, { x },
      [`The value of \`x\` in a skeleton must be \`${VALUE}\``]
    ],
    [
      'another superclass',
      `${kindOf(F, 'final class K extends String')}${constOf('x')}`, { x },
      ['The skeleton must declare `K` with `extends Int` (for `x`)']
    ],
    [
      'no superclass', `${kindOf(F, 'final class K')}${constOf('x')}`, { x },
      ['The skeleton must declare `K` with `extends Int` (for `x`)']
    ],
    [
      'a class which is not `final`',
      `${kindOf(F, 'class K extends Int')}${constOf('x')}`, { x },
      ['The skeleton must declare `K` as `final` (for `x`)']
    ],
    [
      'a method which one constant has, and others do not',
      `${kindOf()}${constOf('x')}${constOf('y')}${constOf('z')}`,
      { x, y: valueOf({ g: NO_ARGS }), z: valueOf({ g: NO_ARGS }) },
      [
        'Cannot declare the method `f` of `K` in a skeleton: it is not built in '
          + '(for `y` and `z`)',
        'The skeleton must declare the method `g` of `K`, which is built in '
          + '(for `y` and `z`)'
      ]
    ],
    [
      'a method of the constants\' class',
      `${kindOf(`${F}\n\n${F.replace(' f()', ' toFloat()')}`)}${constOf('x')}`,
      { x },
      [
        'Cannot declare the method `toFloat` of `K` in a skeleton: it is '
          + 'inherited from `Int` (for `x`)'
      ]
    ],
    [
      'other arguments', `${kindOf()}${constOf('x')}${constOf('y')}`,
      {
        x,
        y: valueOf({ f: { ...NO_ARGS, keywords: [{ key: 'k', opt: true }] } })
      },
      [
        'The skeleton declares the method `f` of `K` with the arguments `()`; '
          + 'the built-in method takes `(k: ?-)` (for `y`)'
      ]
    ],
    [
      'a method with no example',
      `${kindOf(F.replace(/\n```[^]*```/, ''))}${constOf('x')}`, { x },
      [
        'No example in the doc comment of the method `f` of `K`: a `console` '
          + 'block must end its description'
      ]
    ],
    [
      'a kind with no doc',
      `${kindOf().replace(/^---[^]*?---\n/, '')}${constOf('x')}`, { x },
      ['No doc comment on `K`']
    ]
  ])('are reported for %s', (what_unused, text, builtIns, problems) => {
    let found = /** @type {ReadonlyArray<string>} */ ([]);

    try {
      read(text, builtIns);
    } catch (e) {
      if (!(e instanceof ReferenceProblems)) {
        throw e;
      }

      found = e.problems;
    }

    expect(found).toStrictEqual(
      problems.map((problem) => `\`core:m\`: ${problem}.`));
  });
});
