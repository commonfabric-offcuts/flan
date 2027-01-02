import { Fval1Stringifier } from '@this/codec-fval1';
import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { VarId } from '#x/VarId';

/** @typedef {Array<[string, VarId, string]>} Cases */

describe('VarId', () => {
  test.each(/** @type {Cases} */ ([
    ['BREAK', VarId.BREAK, 'break'],
    ['CONTINUE', VarId.CONTINUE, 'continue'],
    ['RETURN', VarId.RETURN, 'return'],
    ['THIS', VarId.THIS, 'this'],
    ['CLASS', VarId.CLASS, 'class'],
    ['EMIT', VarId.EMIT, 'emit']
  ]))('`%s` has its role, and no name', (label_unused, id, role) => {
    expect(id).toBeInstanceOf(FabricPickle);
    expect(id.role).toBe(role);
    expect(id.name).toBeNull();
    expect(Fval1Stringifier.stringify(id).replace(/\s+/g, ' '))
      .toBe(`#core.flan.ast.VarId@1 { role: @${role} }`);
  });

  test('has `ROLES`, those and that of a `block`\'s breaker', () => {
    expect(VarId.ROLES).toStrictEqual(['breaker', 'break', 'continue',
      'return', 'this', 'class', 'emit']);
  });

  test('`isBreaker` tells the ids of breakers', () => {
    for (const id of [VarId.ofBreaker('k'), VarId.BREAK, VarId.CONTINUE,
      VarId.RETURN]) {
      expect(id.isBreaker).toBe(true);
    }

    expect(VarId.THIS.isBreaker).toBe(false);
    expect(VarId.CLASS.isBreaker).toBe(false);
    expect(VarId.EMIT.isBreaker).toBe(false);
  });

  describe('ofBreaker()', () => {
    test.each(['k', 'break', 'a b', ''])('makes the id of the block `%s`\'s',
      (name) => {
        const id = VarId.ofBreaker(name);

        expect(id.role).toBe(VarId.BREAKER_ROLE);
        expect(id.name).toBe(name);
        expect(VarId.ofBreaker(name)).toBe(id);
      });

    test('makes another for each name', () => {
      expect(VarId.ofBreaker('j')).not.toBe(VarId.ofBreaker('k'));
      expect(VarId.ofBreaker('break')).not.toBe(VarId.BREAK);
    });

    test('takes a name as long as a symbol may be', () => {
      const name = 'a'.repeat(1024);

      expect(VarId.ofBreaker(name).name).toBe(name);
    });

    test('throws for what is not a string', () => {
      expect(() => VarId.ofBreaker(/** @type {*} */ (1)))
        .toThrow(FlanArgError);
    });
  });

  test('`ofRoleElseNull()` gets the id of a role with no name', () => {
    expect(VarId.ofRoleElseNull('break')).toBe(VarId.BREAK);
    expect(VarId.ofRoleElseNull('continue')).toBe(VarId.CONTINUE);
    expect(VarId.ofRoleElseNull('return')).toBe(VarId.RETURN);
    expect(VarId.ofRoleElseNull('this')).toBe(VarId.THIS);
    expect(VarId.ofRoleElseNull('breaker')).toBeNull();
    expect(VarId.ofRoleElseNull('x')).toBeNull();
  });

  test('`check()` takes a name or a `VarId`, and nothing else', () => {
    expect(VarId.check('x')).toBe('x');
    expect(VarId.check(VarId.BREAK)).toBe(VarId.BREAK);

    for (const bad of [null, undefined, 1, {}]) {
      expect(() => VarId.check(bad)).toThrow(FlanArgError);
    }
  });

  test('is made only by the class itself', () => {
    expect(() => new VarId({}, 'break', null)).toThrow(FlanArgError);
  });
});
