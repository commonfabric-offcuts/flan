import { Fvj1Guarantees } from '@this/codec-fvj1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FabricImplementation } from '@this/std-builtins';
import { FormatLimits, StringUtil } from '@this/util';

/**
 * Gets a field of a record, which must be there.
 *
 * @param {FabricRecord} record The record.
 * @param {string} key The key.
 * @returns {*} The value.
 */
function fieldOf(record, key) {
  const result = record.getElseNull(key);

  expect(result).not.toBeNull();

  return result;
}

describe('.RECORD', () => {
  const record = FabricImplementation.RECORD;

  test('holds `build` and `limits`', () => {
    expect(record).toBeInstanceOf(FabricRecord);
    expect([...record.keys()]).toStrictEqual(['build', 'limits']);
  });

  test('`build` is the name and a version', () => {
    const build   = fieldOf(record, 'build');
    const version = fieldOf(build, 'version');

    expect([...build.keys()]).toStrictEqual(['name', 'version']);
    expect(fieldOf(build, 'name')).toStrictEqual(FabricString.from('flan-js'));
    expect(version).toBeInstanceOf(FabricString);
    expect(version.value).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+/);
  });

  test.each`
    key                     | figure
    ${'arrayLength'}        | ${FabricArray.MAX_LENGTH}
    ${'blobLength'}         | ${FabricBlob.MAX_LENGTH}
    ${'comparisonDepth'}    | ${BaseFabricValue.MAX_EQUALS_DEPTH}
    ${'intBits'}            | ${FabricInt.MAX_BITS}
    ${'nestingDepth'}       | ${FormatLimits.MAX_DEPTH}
    ${'recursionDepth'}     | ${FabricImplementation.RECURSION_DEPTH}
    ${'sourceNestingDepth'} | ${FabricImplementation.SOURCE_NESTING_DEPTH}
    ${'stringLength'}       | ${StringUtil.MAX_LENGTH}
    ${'symbolLength'}       | ${FabricSymbol.MAX_LENGTH}
  `('`limits[@$key]` is the figure the implementation uses', ({ key, figure }) => {
    const limits = fieldOf(record, 'limits');

    expect(fieldOf(limits, key)).toStrictEqual(new FabricInt(BigInt(figure)));
  });

  test('`limits` has exactly those, and `fvj1`', () => {
    const limits = fieldOf(record, 'limits');

    expect([...limits.keys()]).toStrictEqual([
      'arrayLength', 'blobLength', 'comparisonDepth', 'fvj1', 'intBits',
      'nestingDepth', 'recursionDepth', 'sourceNestingDepth', 'stringLength',
      'symbolLength'
    ]);
  });

  test.each`
    key                   | figure
    ${'arrayLength'}      | ${Fvj1Guarantees.ARRAY_LENGTH}
    ${'blobLength'}       | ${Fvj1Guarantees.BLOB_LENGTH}
    ${'intBits'}          | ${Fvj1Guarantees.INT_BITS}
    ${'nestingDepth'}     | ${Fvj1Guarantees.NESTING_DEPTH}
    ${'recordProperties'} | ${Fvj1Guarantees.RECORD_PROPERTIES}
    ${'stringLength'}     | ${Fvj1Guarantees.STRING_LENGTH}
    ${'symbolLength'}     | ${Fvj1Guarantees.SYMBOL_LENGTH}
  `('`limits[@fvj1][@$key]` is the FVJ1 guarantee', ({ key, figure }) => {
    const fvj1 = fieldOf(fieldOf(record, 'limits'), 'fvj1');

    expect(fieldOf(fvj1, key)).toStrictEqual(new FabricInt(BigInt(figure)));
  });

  test('`limits[@fvj1]` has exactly those', () => {
    const fvj1 = fieldOf(fieldOf(record, 'limits'), 'fvj1');

    expect([...fvj1.keys()]).toStrictEqual([
      'arrayLength', 'blobLength', 'intBits', 'nestingDepth',
      'recordProperties', 'stringLength', 'symbolLength'
    ]);
  });

  test('the guarantees are what the manual states', () => {
    expect(FabricImplementation.RECURSION_DEPTH).toBe(256);
    expect(FabricImplementation.SOURCE_NESTING_DEPTH).toBe(64);
  });
});
