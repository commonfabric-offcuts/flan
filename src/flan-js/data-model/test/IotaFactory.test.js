import { FabricIota, IotaFactory } from '@this/data-model';

describe('IotaFactory', () => {
  test('`makeIota()` counts up from 0, making `iota`s with no name', () => {
    const factory = new IotaFactory();
    const first   = factory.makeIota();

    expect(first).toBeInstanceOf(FabricIota);
    expect(first.sequence).toBe(0n);
    expect(first.name).toBeNull();
    expect(factory.makeIota().sequence).toBe(1n);
    expect(factory.makeIota().sequence).toBe(2n);
  });

  test('each factory has its own count', () => {
    const one = new IotaFactory();
    const two = new IotaFactory();

    expect(one.makeIota().sequence).toBe(0n);
    expect(one.makeIota().sequence).toBe(1n);
    expect(two.makeIota().sequence).toBe(0n);
  });

  test('`makeIota()` gives a name, and counts on in one sequence', () => {
    const factory = new IotaFactory();
    const first   = factory.makeIota();
    const named   = factory.makeIota('emit');

    expect(named.name).toBe('emit');
    expect(named.sequence).toBe(first.sequence + 1n);
    expect(factory.makeIota().sequence).toBe(named.sequence + 1n);
  });

  describe('builtIn()', () => {
    // A number no built-in object has (the implementation's run from `-1`
    // down to `-75`), so that this registration, which lasts for the whole
    // run, is no other test's business.
    test('makes an `iota` of the number and name', () => {
      const iota = IotaFactory.builtIn(-9001n, 'testThing');

      expect(iota.sequence).toBe(-9001n);
      expect(iota.name).toBe('testThing');
      expect(IotaFactory.builtIns.get(-9001n)).toBe('testThing');
    });

    test.each`
      sequence
      ${0n}
      ${5n}
    `('refuses $sequence, which is not a built-in number', ({ sequence }) => {
      expect(() => IotaFactory.builtIn(sequence, 'x')).toThrow();
    });

    test('refuses a number which another built-in object has', () => {
      expect(() => IotaFactory.builtIn(-9001n, 'otherThing')).toThrow(
        /both `testThing` and `otherThing`/);
    });
  });
});
