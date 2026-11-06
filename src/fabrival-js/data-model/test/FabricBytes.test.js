import { FabricBytes, FabricHash, FabricInstance, FabricString, FabricSymbol } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('FabricBytes.copyInto()', () => {
  const bytes = new FabricBytes(new Uint8Array([10, 20, 30, 40, 50]));

  test('copies everything by default', () => {
    const target = new Uint8Array(5);
    expect(bytes.copyInto(target)).toBe(5);
    expect([...target]).toStrictEqual([10, 20, 30, 40, 50]);
  });

  test('honors the target offset and the slice', () => {
    const target = new Uint8Array([0, 0, 0, 0, 0, 0]);
    expect(bytes.copyInto(target, 2, 1, 4)).toBe(3);
    expect([...target]).toStrictEqual([0, 0, 20, 30, 40, 0]);
  });

  test('copies an empty slice as zero bytes', () => {
    const target = new Uint8Array(1);
    expect(bytes.copyInto(target, 0, 2, 2)).toBe(0);
    expect([...target]).toStrictEqual([0]);
  });

  test('rejects a non-array target', () => {
    expect(() => bytes.copyInto([])).toThrow(FabrivalArgumentError);
  });

  test.each`
    args
    ${[new Uint8Array(5), -1]}
    ${[new Uint8Array(5), 0, 3, 2]}
    ${[new Uint8Array(5), 0, 0, 6]}
    ${[new Uint8Array(4)]}
    ${[new Uint8Array(5), 1]}
    ${[new Uint8Array(5), 0.5]}
  `('rejects out-of-range arguments $args', ({ args }) => {
    expect(() => bytes.copyInto(...args)).toThrow(FabrivalArgumentError);
  });

  test('does not expose the internal array', () => {
    const target = new Uint8Array(5);
    bytes.copyInto(target);
    target[0] = 99;
    expect(bytes.value[0]).toBe(10);
  });
});

describe('string-taking constructors', () => {
  test('accept a `FabricString` as well as a `string`', () => {
    const tag = new FabricString('Abc@1');

    expect(new FabricSymbol(tag).string).toBe('Abc@1');
    expect(new FabricSymbol('Abc@1').equals(new FabricSymbol(tag))).toBe(true);
  });

  test('reject other things', () => {
    expect(() => new FabricSymbol(123)).toThrow(FabrivalArgumentError);
  });
});

describe('tag-taking constructors', () => {
  test('take the tag as a `FabricSymbol`, and keep it', () => {
    const tag   = new FabricSymbol('Abc@1');
    const bytes = new FabricBytes(new Uint8Array([1]));

    expect(new FabricInstance(tag, FabricString.from('x')).tag).toBe(tag);
    expect(new FabricHash(tag, bytes).tag).toBe(tag);
  });

  test('reject any other tag, a string included', () => {
    const bytes = new FabricBytes(new Uint8Array([1]));

    for (const tag of [null, undefined, 'Abc@1', new FabricString('Abc@1')]) {
      expect(() => new FabricInstance(tag, FabricString.from('x')))
        .toThrow(FabrivalArgumentError);
      expect(() => new FabricHash(tag, bytes)).toThrow(FabrivalArgumentError);
    }
  });

  test('`FabricString.from()` returns the same instance for a `FabricString`', () => {
    const s = new FabricString('q');
    expect(FabricString.from(s)).toBe(s);
    expect(FabricString.from('q').equals(s)).toBe(true);
    expect(() => FabricString.from(1n)).toThrow(FabrivalArgumentError);
  });
});
