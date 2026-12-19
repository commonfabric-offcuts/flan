import { FabricIota, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';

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

  describe('makeShared()', () => {
    test('allocates distinct negative `iota`s downward with the given name', () => {
      const first  = IotaFactory.makeShared('testOne');
      const second = IotaFactory.makeShared('testTwo');

      expect(first).toBeInstanceOf(FabricIota);
      expect(second).toBeInstanceOf(FabricIota);
      expect(first.name).toBe('testOne');
      expect(second.name).toBe('testTwo');
      expect(first.sequence).toBeLessThan(0n);
      expect(second.sequence).toBe(first.sequence - 1n);
    });

    test.each([null, undefined, 1, {}])('refuses non-string name %p', (name) => {
      expect(() => IotaFactory.makeShared(/** @type {*} */ (name)))
        .toThrow(FlanArgError);
    });
  });
});
