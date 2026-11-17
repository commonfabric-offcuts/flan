import { FabricInt, FabricIota, FabricSymbol } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('FabricIota', () => {
  test('holds its sequence number', () => {
    const iota = new FabricIota(7n);

    expect(iota.typeName).toBe('iota');
    expect(iota.sequence).toBe(7n);
    expect(iota['_model_get sequence']().equals(new FabricInt(7n))).toBe(true);
    expect(iota['_model_get type']().equals(new FabricSymbol('iota'))).toBe(true);
    expect(Object.isFrozen(iota)).toBe(true);
  });

  test('takes a negative number and one past the safe integers', () => {
    expect(new FabricIota(-1n).sequence).toBe(-1n);
    expect(new FabricIota(2n ** 70n).sequence).toBe(2n ** 70n);
  });

  test('is equal only to itself', () => {
    const iota = new FabricIota(0n);

    expect(iota.equals(iota)).toBe(true);
    expect(iota.equals(new FabricIota(0n))).toBe(false);
    expect(iota.equals(new FabricIota(1n))).toBe(false);
    expect(iota.equals(new FabricInt(0n))).toBe(false);
  });

  test.each([[0], ['0'], [null], [undefined]])(
    'throws an argument error for the sequence number %p', (sequence) => {
      expect(() => new FabricIota(/** @type {*} */ (sequence)))
        .toThrow(FabrivalArgumentError);
    });
});
