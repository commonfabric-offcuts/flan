import { FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { Block } from '#x/Block';
import { Literal } from '#x/Literal';
import { Program } from '#x/Program';
import { TopLevelBlocks } from '#x/TopLevelBlocks';
import { VarDef } from '#x/VarDef';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

const ref = (/** @type {string} */ name) => VarRef.of(name);
const def = (/** @type {string} */ name, mutable = false) =>
  VarDef.of(name, Literal.of(new FabricInt(1n)), null, false, mutable);

/**
 * Makes a block.
 *
 * @param {Array<*>} statements The statements.
 * @param {?FlanExpression} [result] The result, or `null`.
 * @param {Array<VarDef>} [vars] The variable definitions.
 * @param {boolean} [resultOpt] Whether the result may produce `void`.
 * @returns {Block} The block.
 */
function block(statements, result = null, vars = [], resultOpt = false) {
  return Block.of(statements, result, null, null, vars, [], resultOpt);
}

// `a; const b = 1; c; const d = 1; e`, as the parser nests it.
const inner  = block([ref('e')], null, [def('d')]);
const middle = block([ref('c'), inner], null, [def('b')]);
const outer  = block([ref('a'), middle]);

describe('TopLevelBlocks', () => {
  test('`chainOf()` follows nested blocks, as statements and as results', () => {
    expect(TopLevelBlocks.chainOf(outer)).toStrictEqual([outer, middle, inner]);

    const withResult = block([ref('a')], inner, [], true);

    expect(TopLevelBlocks.chainOf(withResult))
      .toStrictEqual([withResult, inner]);
  });

  test('`chainOf()` does not follow a block with a breaker, or with no definition first', () => {
    const named = Block.of([ref('x')], null, null, VarId.ofBreaker('k'), [def('v')]);
    const bare  = block([ref('x')]);

    expect(TopLevelBlocks.chainOf(block([ref('a'), named]))).toHaveLength(1);
    expect(TopLevelBlocks.chainOf(block([ref('a'), bare]))).toHaveLength(1);
  });

  test('`definitionsOf()` gives every top-level definition, outermost first', () => {
    expect(TopLevelBlocks.definitionsOf(outer).map((d) => d.id))
      .toStrictEqual(['b', 'd']);
  });

  test('`withResult()` gives the innermost block the result, in place of the nesting statements', () => {
    const made  = TopLevelBlocks.withResult(outer, ref('d'));
    const chain = TopLevelBlocks.chainOf(made);

    expect(chain).toHaveLength(3);
    expect(chain[0].statements.map((s) => s.kind)).toStrictEqual(['varRef']);
    expect(chain[1].statements.map((s) => s.kind)).toStrictEqual(['varRef']);
    expect(/** @type {*} */ (chain[2].result).id).toBe('d');
    expect(chain[0].resultOpt).toBe(true);
  });
});

describe('Program `exports`', () => {
  const body = block([ref('a'), block([], null, [def('b'), def('c', true)])],
    null, [def('a')]);

  test('names top-level `const`s, each once', () => {
    const program = Program.of([], body, null, null, ['b', 'a']);

    expect(program.exports).toStrictEqual(['b', 'a']);
    expect(Program.of([], body).exports).toStrictEqual([]);
  });

  test.each`
    exports        | problem
    ${['x']}       | ${'is not defined at the program\'s top level'}
    ${['c']}       | ${'is a `let`, which cannot be exported'}
    ${['a', 'a']}  | ${'is exported twice'}
  `('throws for $exports', ({ exports, problem }) => {
    expect(Program.exportProblemOf(body, exports)?.problem).toBe(problem);
    expect(() => Program.of([], body, null, null, exports))
      .toThrow(FlanArgError);
  });

  test('requires a body without a top-level result', () => {
    const withResult = block([], ref('a'), [def('a')]);

    expect(Program.hasTopResult(withResult)).toBe(true);
    expect(Program.hasTopResult(body)).toBe(false);
    expect(() => Program.of([], withResult, null, null, ['a']))
      .toThrow(FlanArgError);
    expect(Program.of([], withResult).exports).toStrictEqual([]);
  });

  test('is in the value only when there are exports', () => {
    const program = Program.of([], body, null, null, ['a']);
    const payload = /** @type {*} */ (program.payload);

    expect(payload.getElseNull('exports')?.size).toBe(1);
    expect(/** @type {*} */ (Program.of([], body).payload)
      .getElseNull('exports')).toBeNull();
  });
});
