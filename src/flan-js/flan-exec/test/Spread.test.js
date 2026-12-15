import { FabricArray, FabricInt, FabricRecord } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FlanAst, FreeVariables } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Translator } from '#p/Translator';

/** @typedef {import('#p/Environment').Environment} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'iota', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/** @type {Translator} A translator with the standard parameters. */
const TRANSLATOR =
  new Translator(ImportSources.CORE);

/**
 * Makes a function which evaluates the text of an expression, for a check
 * that it throws.
 *
 * @param {string} text The text.
 * @param {import('#p/Environment').Environment} env The environment.
 * @returns {() => *} The function.
 */
const runner = (text, env) => () =>
  TRANSLATOR.translateExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(env);

/**
 * Collects the kinds of the nodes of a tree, the tree's own included.
 *
 * @param {*} node The node.
 * @param {Set<string>} kinds The kinds so far.
 * @returns {Set<string>} The kinds.
 */
const kindsOf = (node, kinds = new Set()) => {
  if (FlanAst.isExpression(node)) {
    kinds.add(node.kind);
  }

  for (const child of [node.target, node.args, node.operands].flat()) {
    if ((child !== undefined) && (child !== null)) {
      kindsOf(child, kinds);
    }
  }

  return kinds;
};

describe('spreads', () => {
  test.each`
    text
    ${'[...x]'}
    ${'[1, ...x, (x)]'}
    ${'{ ...r }'}
    ${'{ a: 1, ...r, (k): v, c: delete }'}
    ${'[1].f(...x)'}
    ${'[1].f(1, ...x)'}
  `('are not nodes: $text has only expression nodes', ({ text }) => {
    const node = FlanParser.parseExpression(text);

    for (const kind of kindsOf(node)) {
      expect(FlanAst.EXPRESSION_KINDS).toContain(kind);
    }
  });

  test('in a record literal, the record\'s properties, which must be a record', () => {
    const record = new FabricRecord([['a', new FabricInt(2n)]]);
    const env    = envOf(new Vat(ImportSources.CORE))
      .with('x', new FabricInt(1n))
      .with('r', record);
    const run    = (text) => runner(text, env);

    expect(FreeVariables.of(FlanParser.parseExpression('{ ...x }')))
      .toStrictEqual(['x']);
    expect(run('{ ...x }')).toThrow(FlanRuntimeError);
    expect(run('{ ...x }'))
      .toThrow('Cannot convert a value of class `Int` to class `Record`.');

    const result = /** @type {FabricRecord} */ (run('{ ...r, b: 3 }')());

    expect(result.typeName).toBe('record');
    expect(result.size).toBe(2);
    // The record itself: nothing is copied.
    expect(run('{ ...r }')()).toBe(record);
  });

  test('in a record literal, later wins, in either direction', () => {
    const value = (text) => /** @type {FabricRecord} */ (
      runner(text, envOf(new Vat(ImportSources.CORE)))());
    const aOf   = (text) => /** @type {FabricInt} */ (
      value(text).getElseNull('a')).value;

    expect(aOf('{ a: 1, ...{ a: 2 } }')).toBe(2n);
    expect(aOf('{ ...{ a: 2 }, a: 1 }')).toBe(1n);
    expect(aOf('{ ...{ a: 1 }, ...{ a: 2 } }')).toBe(2n);
    expect(aOf('{ ...{ a: 1 }, (@a): 3 }')).toBe(3n);
    expect(value('{ ...{ a: 1 }, a: delete }').size).toBe(0);
    expect(value('{ a: delete, ...{ a: 1 } }').size).toBe(1);
  });

  test('in an array literal, the array\'s items, which must be an array or convert to one', () => {
    const env = envOf(new Vat(ImportSources.CORE)).with('x', new FabricInt(1n));
    const run = (text) => runner(text, env);

    // In an array literal, a spread's array is an argument of the `concat`
    // call the literal desugars to, which converts a non-array by `as`.
    expect(run('[...x]'))
      .toThrow('Cannot convert a value of class `Int` to class `Array`.');
    expect(run('{ ...x }'))
      .toThrow('Cannot convert a value of class `Int` to class `Record`.');
    // Among a call's arguments, a spread's operand is the arguments of the
    // call's message made as it runs, converted the same way.
    expect(run('[1].f(...x)'))
      .toThrow('Cannot convert a value of class `Int` to class `Array`.');
    expect(/** @type {FabricArray} */ (run('[..."ab"]')()).length).toBe(2);
  });

  test.each`
    array                           | index
    ${'[hole]'}                     | ${0}
    ${'[1, 2, hole]'}               | ${2}
    ${'[1, hole * 3, 2]'}           | ${1}
    ${'[1, 2, hole * 4000000000]'}  | ${2}
  `('among arguments, has no holes: $array has one at $index', ({ array, index }) => {
    const run = runner(`intrinsics.array(...${array})`,
      envOf(new Vat(ImportSources.CORE)));

    expect(run)
      .toThrow(`Arguments must not have holes; index ${index} is a hole.`);
  });

  test('in an array literal, its array may have holes', () => {
    // There, a spread's array is an argument of the `concat` call the
    // literal desugars to, which keeps holes.
    const result = /** @type {FabricArray} */ (
      TRANSLATOR.translateExpression(FlanParser.parseExpression('[...[hole]]'))
        .evaluateElseNull(envOf(new Vat(ImportSources.CORE))));

    expect(result).toBeInstanceOf(FabricArray);
    expect(result.length).toBe(1);
    expect(result.size).toBe(0);
  });
});
