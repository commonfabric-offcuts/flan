import { NameScope } from '#p/NameScope';

describe('NameScope', () => {
  test('has the names declared in it, at first and later', () => {
    const scope = new NameScope(null, ['a']);

    scope.add('b');
    expect(['a', 'b', 'c'].map((name) => scope.has(name)))
      .toStrictEqual([true, true, false]);
  });

  test('has the names around it, those which are declared later included', () => {
    const outermost = new Set(['a']);
    const outer     = new NameScope(outermost, ['b']);
    const inner     = new NameScope(new NameScope(outer), ['c']);

    outer.add('d');
    expect(['a', 'b', 'c', 'd', 'e'].map((name) => inner.has(name)))
      .toStrictEqual([true, true, true, true, false]);
    expect(outer.has('c')).toBe(false);
    expect(outermost.has('b')).toBe(false);
  });

  test('has the breaker of its block', () => {
    const scope = new NameScope(null, ['a'], 'b');

    expect(['a', 'b', 'c'].map((name) => scope.has(name)))
      .toStrictEqual([true, true, false]);
  });

  test('finds what binds a name, the nearest first', () => {
    const outer    = new NameScope(new Set(['a']), ['b'], 'c');
    const block    = new NameScope(outer, [], 'b');
    const func     = new NameScope(block, ['d'], null, true);
    const inner    = new NameScope(func, ['c'], 'e');
    const names    = ['a', 'b', 'c', 'd', 'e', 'f'];
    const allIn    = (/** @type {NameScope} */ scope) =>
      names.map((name) => scope.bindingOf(name));

    expect(allIn(block)).toStrictEqual(
      ['declaration', 'breaker', 'breaker', null, null, null]);
    expect(allIn(func)).toStrictEqual([
      'declaration', 'outerBreaker', 'outerBreaker', 'declaration', null, null
    ]);
    expect(allIn(inner)).toStrictEqual([
      'declaration', 'outerBreaker', 'declaration', 'declaration', 'breaker',
      null
    ]);
  });

  test('has a declaration in place of the breaker which it hides', () => {
    const scope = new NameScope(null, [], 'a');

    expect(scope.bindingOf('a')).toBe('breaker');
    scope.add('a');
    expect(scope.bindingOf('a')).toBe('declaration');
  });
});
