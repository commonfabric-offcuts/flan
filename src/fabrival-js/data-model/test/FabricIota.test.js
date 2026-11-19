import {
  FabricInt, FabricIota, FabricNull, FabricString, FabricSymbol
} from '@this/data-model';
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

  test('has no name unless it is given one', () => {
    const plain = new FabricIota(7n);
    const named = new FabricIota(-2n, 'stdout');

    expect(plain.name).toBeNull();
    expect(plain['_model_get name']()).toBe(FabricNull.INSTANCE);
    expect(new FabricIota(7n, null).name).toBeNull();
    expect(named.name).toBe('stdout');
    expect(named['_model_get name']().equals(new FabricString('stdout')))
      .toBe(true);
    expect(named.sequence).toBe(-2n);
    expect(new FabricIota(1n, '').name).toBe('');
  });

  test('is not equal to another with the same name', () => {
    const one = new FabricIota(-2n, 'same');

    expect(one.equals(new FabricIota(-2n, 'same'))).toBe(false);
    expect(one.equals(new FabricIota(-3n, 'same'))).toBe(false);
  });

  test.each([[1], [true], [undefined], [Symbol('x')], [{}]])(
    'throws an argument error for the name %p', (name) => {
      // A call with `undefined` takes the default; the others are not names.
      if (name === undefined) {
        expect(new FabricIota(0n, name).name).toBeNull();
      } else {
        expect(() => new FabricIota(0n, /** @type {*} */ (name)))
          .toThrow(FabrivalArgumentError);
      }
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
