import { FabricIota, IotaFactory, SystemIotas } from '@this/data-model';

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

  test('`internally()` makes internal `iota`s, taking no number', () => {
    const factory = new IotaFactory();

    expect(factory.isInternal).toBe(false);

    const got = factory.internally(() => {
      expect(factory.isInternal).toBe(true);

      return factory.makeIota('x');
    });

    expect(SystemIotas.isInternal(got)).toBe(true);
    expect(got.name).toBe('x');
    expect(factory.isInternal).toBe(false);
    expect(factory.makeIota().sequence).toBe(0n);
  });

  test('`internally()` is over when its function throws', () => {
    const factory = new IotaFactory();

    expect(() => factory.internally(() => { throw new Error('Florp.'); }))
      .toThrow('Florp.');
    expect(factory.isInternal).toBe(false);
  });

  test('one made for the system\'s own code makes only internal `iota`s', () => {
    const factory = new IotaFactory(true);

    expect(factory.isInternal).toBe(true);
    expect(SystemIotas.isInternal(factory.makeIota())).toBe(true);
  });
});
