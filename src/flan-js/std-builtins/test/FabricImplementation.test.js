import {
  BaseFabricValue, FabricArray, FabricInt, FabricRecord, FabricString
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
    ${'comparisonDepth'}    | ${BaseFabricValue.MAX_EQUALS_DEPTH}
    ${'intBits'}            | ${FabricInt.MAX_BITS}
    ${'nestingDepth'}       | ${FormatLimits.MAX_DEPTH}
    ${'recursionDepth'}     | ${FabricImplementation.RECURSION_DEPTH}
    ${'sourceNestingDepth'} | ${FabricImplementation.SOURCE_NESTING_DEPTH}
    ${'stringLength'}       | ${StringUtil.MAX_LENGTH}
  `('`limits[@$key]` is the figure the implementation uses', ({ key, figure }) => {
    const limits = fieldOf(record, 'limits');

    expect(fieldOf(limits, key)).toStrictEqual(new FabricInt(BigInt(figure)));
  });

  test('`limits` has exactly those', () => {
    const limits = fieldOf(record, 'limits');

    expect([...limits.keys()]).toStrictEqual([
      'arrayLength', 'comparisonDepth', 'intBits', 'nestingDepth',
      'recursionDepth', 'sourceNestingDepth', 'stringLength'
    ]);
  });

  test('the guarantees are what the manual states', () => {
    expect(FabricImplementation.RECURSION_DEPTH).toBe(256);
    expect(FabricImplementation.SOURCE_NESTING_DEPTH).toBe(256);
  });
});
