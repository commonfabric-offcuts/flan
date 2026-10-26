import { Hole } from '@this/data-model';


describe('Hole', () => {
  test('has exactly one instance, which is frozen', () => {
    expect(Hole.INSTANCE).toBeInstanceOf(Hole);
    expect(Object.isFrozen(Hole.INSTANCE)).toBe(true);
  });

  test('refuses to construct a second instance', () => {
    expect(() => new Hole()).toThrow(/exactly one/);
  });

  test('describes itself as `void`', () => {
    expect(String(Hole.INSTANCE)).toBe('void');
  });
});
