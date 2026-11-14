/**
 * Tests of the four temporal types together (`FabricEpochNsec`,
 * `FabricEpochDay`, `FabricDurationNsec`, and `FabricDurationDay`), each of
 * which wraps an integer, and of their base, `BaseTemporal`.
 */

import {
  FabricDurationDay, FabricDurationNsec, FabricEpochDay, FabricEpochNsec,
  FabricInt
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { BaseTemporal } from '#p/BaseTemporal';

describe('temporal types', () => {
  test.each`
    cls                   | typeName
    ${FabricEpochNsec}    | ${'epochNsec'}
    ${FabricEpochDay}     | ${'epochDay'}
    ${FabricDurationNsec} | ${'durationNsec'}
    ${FabricDurationDay}  | ${'durationDay'}
  `('$typeName wraps an integer', ({ cls, typeName }) => {
    const v = new cls(5n);
    expect(v.typeName).toBe(typeName);
    expect(v.value).toBe(5n);
    expect(v._model_value).toBeInstanceOf(FabricInt);
    expect(v._model_value.value).toBe(5n);
    expect(new cls(new FabricInt(5n)).equals(v)).toBe(true);
    expect(new cls(6n).equals(v)).toBe(false);
    expect(Object.isFrozen(v)).toBe(true);
    expect(() => new cls(5)).toThrow(FabrivalArgumentError);
    expect(() => new cls('5')).toThrow(FabrivalArgumentError);
  });

  test('the base is abstract and types are distinct', () => {
    expect(() => new BaseTemporal(1n)).toThrow(FabrivalArgumentError);
    expect(new FabricEpochNsec(1n).equals(new FabricDurationNsec(1n)))
      .toBe(false);
  });
});
