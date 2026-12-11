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

  test('`makeSystemIota()` counts down from `SYSTEM_FIRST`, apart from the program\'s', () => {
    const factory = new IotaFactory();
    const first   = factory.makeSystemIota('emit');
    const second  = factory.makeSystemIota();

    expect(first.sequence).toBe(IotaFactory.SYSTEM_FIRST);
    expect(first.name).toBe('emit');
    expect(second.sequence).toBe(IotaFactory.SYSTEM_FIRST - 1n);
    expect(second.name).toBeNull();
    expect(factory.makeIota().sequence).toBe(0n);
    expect(first).not.toBe(second);
    expect(first.equals(second)).toBe(false);
  });

  describe('builtIn()', () => {
    test('makes an `iota` of the number and name', () => {
      const iota = IotaFactory.builtIn(-1n, 'iota');

      expect(iota.sequence).toBe(-1n);
      expect(iota.name).toBe('iota');
      expect(IotaFactory.builtIns.get(-1n)).toBe('iota');
    });

    test.each`
      sequence
      ${0n}
      ${5n}
      ${IotaFactory.SYSTEM_FIRST}
      ${IotaFactory.SYSTEM_FIRST - 1n}
    `('refuses $sequence, which is not a built-in number', ({ sequence }) => {
      expect(() => IotaFactory.builtIn(sequence, 'x')).toThrow();
    });

    test('refuses a number which another built-in object has', () => {
      expect(() => IotaFactory.builtIn(-1n, 'notIota')).toThrow(
        /both `iota` and `notIota`/);
    });
  });
});
