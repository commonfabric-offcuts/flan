import { EscapeTargets } from '#p/EscapeTargets';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

// Small builders for hand-made trees.
const ref     = (/** @type {import('#x/VarId').Id} */ id) => VarRef.of(id);
const fn      = (/** @type {*} */ body) => FunctionNode.of(null, [], body);
const callOf  = (/** @type {VarId} */ id, name = 'break') =>
  Call.of(ref(id), name, []);
const blockOf = (/** @type {VarId} */ id, /** @type {*} */ body) =>
  Block.of([body], null, null, id);

describe('EscapeTargets.firstOf()', () => {
  test.each([VarId.BREAK, VarId.CONTINUE, VarId.RETURN])(
    'finds a reference to a breaker which is not the target of a call of `break`',
    (id) => {
      const message = `Cannot use the breaker of a \`${id.role}\` except to call `
        + 'its `break`.';

      expect(EscapeTargets.firstOf(blockOf(id, ref(id))))
        .toStrictEqual({ message, path: ['statements', 0] });
      expect(EscapeTargets.firstOf(blockOf(id, callOf(id, 'get class'))))
        .toStrictEqual({ message, path: ['statements', 0, 'target'] });
      expect(EscapeTargets.firstOf(blockOf(id, callOf(id)))).toBeNull();
    });

  test('finds a `return` of no block in its own function', () => {
    const message = 'Cannot use `return` here: no block which it ends encloses '
      + 'it in this function.';
    const ret     = callOf(VarId.RETURN);

    expect(EscapeTargets.firstOf(ret))
      .toStrictEqual({ message, path: ['target'] });
    expect(EscapeTargets.firstOf(blockOf(VarId.RETURN, fn(ret))))
      .toStrictEqual({ message, path: ['statements', 0, 'expr', 'target'] });
    expect(EscapeTargets.firstOf(fn(blockOf(VarId.RETURN, ret)))).toBeNull();
  });

  test('finds none for a `block`\'s breaker, whatever is done with it', () => {
    const id = VarId.ofBreaker('k');

    expect(EscapeTargets.firstOf(blockOf(id, fn(ref(id))))).toBeNull();
    expect(EscapeTargets.firstOf(ref(id))).toBeNull();
  });
});
