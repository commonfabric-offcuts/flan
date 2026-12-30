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

  test('hides names around it, but none declared in it or inside it', () => {
    const outer  = new NameScope(new Set(['a']), ['b', 'c']);
    const hiding = new NameScope(outer, ['c'], new Set(['a', 'b', 'c']));
    const inner  = new NameScope(hiding, ['b']);

    expect(['a', 'b', 'c'].map((name) => hiding.has(name)))
      .toStrictEqual([false, false, true]);
    expect(['a', 'b', 'c'].map((name) => inner.has(name)))
      .toStrictEqual([false, true, true]);
  });
});
