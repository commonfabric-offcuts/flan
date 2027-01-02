import { FlanArgError } from '@this/error';

import { NameScope } from '#p/NameScope';
import { VarId } from '#x/VarId';

describe('NameScope', () => {
  test('has the names declared in it, at first and later', () => {
    const scope = new NameScope(null, ['a']);

    scope.add('b');
    expect(['a', 'b', 'c'].map((name) => scope.has(name)))
      .toStrictEqual([true, true, false]);
  });

  test('has the names around it, those which are declared later included', () => {
    const outermost = /** @type {Set<*>} */ (new Set(['a']));
    const outer     = new NameScope(outermost, ['b']);
    const inner     = new NameScope(new NameScope(outer), ['c']);

    outer.add('d');
    expect(['a', 'b', 'c', 'd', 'e'].map((name) => inner.has(name)))
      .toStrictEqual([true, true, true, true, false]);
    expect(outer.has('c')).toBe(false);
    expect(outermost.has('b')).toBe(false);
  });

  test('has the breaker of its block, apart from the names', () => {
    const scope = new NameScope(null, ['a'], VarId.ofBreaker('b'));
    const ids   = ['a', 'b', VarId.ofBreaker('a'), VarId.ofBreaker('b')];

    expect(ids.map((id) => scope.has(id)))
      .toStrictEqual([true, false, false, true]);
  });

  test('finds what binds an id, the nearest first', () => {
    const outer    = new NameScope(
      /** @type {Set<*>} */ (new Set(['a'])), ['b'], VarId.BREAK);
    const block    = new NameScope(outer, [], VarId.ofBreaker('b'));
    const func     = new NameScope(block, ['d'], null, true);
    const inner    = new NameScope(func, [], VarId.BREAK);
    const ids      = ['a', 'b', 'd', VarId.ofBreaker('b'), VarId.BREAK,
      VarId.RETURN];
    const allIn    = (/** @type {NameScope} */ scope) =>
      ids.map((id) => scope.bindingOf(id));

    expect(allIn(block)).toStrictEqual(
      ['declaration', 'declaration', null, 'breaker', 'breaker', null]);
    expect(allIn(func)).toStrictEqual([
      'declaration', 'declaration', 'declaration', 'outerBreaker',
      'outerBreaker', null
    ]);
    expect(allIn(inner)).toStrictEqual([
      'declaration', 'declaration', 'declaration', 'outerBreaker', 'breaker',
      null
    ]);
  });

  test('has an id which is not a breaker\'s, as it does a name', () => {
    const scope = new NameScope(new NameScope(null, [VarId.THIS]), [], null,
      true);

    expect(scope.bindingOf(VarId.THIS)).toBe('declaration');
    expect(scope.has(VarId.CLASS)).toBe(false);
  });

  test('throws for what is not an id', () => {
    const scope = new NameScope(null);

    for (const id of [null, undefined, 5, {}]) {
      expect(() => scope.has(/** @type {*} */ (id))).toThrow(FlanArgError);
    }
  });
});
