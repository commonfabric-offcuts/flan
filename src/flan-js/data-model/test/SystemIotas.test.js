import { FabricIota, SystemIotas } from '@this/data-model';

describe('SystemIotas', () => {
  test('`NAMES` has each unique name once, in order', () => {
    const { NAMES } = SystemIotas;

    expect([...NAMES].sort()).toStrictEqual([...NAMES]);
    expect(new Set(NAMES).size).toBe(NAMES.length);
    expect(Object.isFrozen(NAMES)).toBe(true);
  });

  test('numbers the names up to `-1`, in order', () => {
    const { NAMES } = SystemIotas;

    expect(NAMES.map((n) => SystemIotas.sharedIota(n, 'x').sequence))
      .toStrictEqual(NAMES.map((n_unused, i) => BigInt(i - NAMES.length)));
    expect(SystemIotas.sharedIota(/** @type {string} */ (NAMES.at(-1)), 'x')
      .sequence).toBe(-1n);
  });

  test('`sharedIota()` and `sharedExport()` make a shared `iota`', () => {
    const one = SystemIotas.sharedIota('core:errors.messageOf', 'messageOf');
    const two = SystemIotas.sharedExport('core:errors', 'messageOf');

    for (const iota of [one, two]) {
      expect(iota).toBeInstanceOf(FabricIota);
      expect(iota.isShared).toBe(true);
      expect(iota.name).toBe('messageOf');
    }

    expect(two.sequence).toBe(one.sequence);
  });

  test('`makerOf()` makes `iota`s which are each a vat\'s own', () => {
    const maker = SystemIotas.makerOf(SystemIotas.EMIT);
    const one   = maker.makeIota();
    const two   = maker.makeIota('two');

    expect(one).not.toBe(two);
    expect(one.name).toBeNull();
    expect(two.name).toBe('two');
    expect(one.isShared).toBe(false);
    expect(two.sequence).toBe(one.sequence);
    expect(one.sequence).toBe(
      SystemIotas.sharedIota(SystemIotas.EMIT, 'x').sequence);
  });

  test('`INTERNAL` makes `iota`s of a number which no name has', () => {
    const iota = SystemIotas.INTERNAL.makeIota('x');

    expect(SystemIotas.isInternal(iota)).toBe(true);
    expect(iota.isShared).toBe(false);
    expect(iota.name).toBe('x');
    expect(SystemIotas.NAMES.some((n) =>
      SystemIotas.isInternal(SystemIotas.sharedIota(n, 'x')))).toBe(false);
    expect(SystemIotas.isInternal(SystemIotas.sharedIota('core:florp.x', 'x')))
      .toBe(true);
  });
});
