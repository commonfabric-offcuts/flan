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
});
