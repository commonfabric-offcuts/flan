import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function } from '#x/Function';
import { UnboundNames } from '#x/UnboundNames';
import { VarDef } from '#x/VarDef';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

// Small builders for hand-made trees.
const ref   = (/** @type {string} */ name) => VarRef.of(name);
const def   = (/** @type {string} */ name, /** @type {*} */ expr) =>
  VarDef.of(name, expr);
const block = (/** @type {Array<*>} */ vars,
    /** @type {Array<*>} */ statements) =>
  Block.of(statements, null, null, null, vars);

describe('UnboundNames.allOf()', () => {
  test('gives the first occurrence of each name, in order', () => {
    const [a, b] = [ref('a'), ref('b')];
    const tree   = block([], [b, a, ref('b'), ref('c')]);

    expect(UnboundNames.allOf(tree, (name) => name === 'c'))
      .toStrictEqual([b, a]);
  });

  test('gives nothing where every name is bound', () => {
    expect(UnboundNames.allOf(block([], [ref('a')]), () => true))
      .toStrictEqual([]);
  });

  test('leaves out what other checks find', () => {
    const tree = block([def('a', ref('a'))],
      [Call.of(VarRef.of(VarId.BREAK), 'break', [])]);

    expect(UnboundNames.allOf(tree, () => false)).toStrictEqual([]);
  });

  test('gives a later use of a name whose first is another error', () => {
    const later = ref('a');
    const tree  = block([], [
      block([def('a', ref('a'))], [ref('a')]), later, ref('a')
    ]);
    const found = UnboundNames.allOf(tree, () => false);

    expect(found).toHaveLength(1);
    expect(found[0]).toBe(later);
  });

  test('gives a later use where the first is in a function', () => {
    const later = ref('q');
    const inner = block([def('q', ref('q'))], [ref('q')]);
    const tree  = block([], [Function.of(null, [], inner), later]);
    const found = UnboundNames.allOf(tree, () => false);

    expect(found).toHaveLength(1);
    expect(found[0]).toBe(later);
  });
});
