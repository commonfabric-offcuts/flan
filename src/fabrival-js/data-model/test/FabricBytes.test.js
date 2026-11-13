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

  test('throws an argument error for a non-array target', () => {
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
  `('throws an argument error for out-of-range arguments $args', ({ args }) => {
    expect(() => bytes.copyInto(...args)).toThrow(FabrivalArgumentError);
  });

  test('does not expose the internal array', () => {
    const target = new Uint8Array(5);
    bytes.copyInto(target);
    target[0] = 99;
    expect(bytes.value[0]).toBe(10);
  });
});

describe('FabricBytes._unsafe_borrowBytes()', () => {
  test('returns the same array on every call, holding the value\'s bytes', () => {
    const given = new Uint8Array([1, 2, 3]);
    const bytes = new FabricBytes(given);
    const got   = bytes._unsafe_borrowBytes();

    expect(got).toBe(bytes._unsafe_borrowBytes());
    expect(got).not.toBe(given);
    expect([...got]).toStrictEqual([1, 2, 3]);
  });

  test('returns the storage itself, so that a write to it changes the value (the hazard its name warns of)', () => {
    const bytes   = new FabricBytes(new Uint8Array([1, 2, 3]));
    const storage = bytes._unsafe_borrowBytes();

    try {
      storage[0] = 99;
      expect(bytes.value[0]).toBe(99);
      expect(bytes.equals(new FabricBytes(new Uint8Array([1, 2, 3]))))
        .toBe(false);
    } finally {
      storage[0] = 1;
    }

    expect(bytes.equals(new FabricBytes(new Uint8Array([1, 2, 3]))))
      .toBe(true);
  });
});

describe('FabricBytes._unsafe_adoptBytes()', () => {
  const filled = (length) =>
    Uint8Array.from({ length }, (_unused, i) => (i * 13) & 0xff);

  test.each`
    length
    ${0}
    ${1}
    ${1023}
    ${1024}
    ${100_000}
  `('makes a value of the bytes, which the given array cannot change ($length bytes)', ({ length }) => {
    const given = filled(length);
    const bytes = FabricBytes._unsafe_adoptBytes(given);

    expect(bytes.equals(new FabricBytes(filled(length)))).toBe(true);

    // The given array is either detached (and so empty) or not the storage.
    for (let i = 0; i < given.length; i++) {
      given[i] = 7;
    }

    expect(bytes.equals(new FabricBytes(filled(length)))).toBe(true);
  });

  test('takes over a large array\'s whole buffer, detaching the given array', () => {
    const given = filled(100_000);
    const bytes = FabricBytes._unsafe_adoptBytes(given);

    expect(given.length).toBe(0);
    expect(given.buffer.byteLength).toBe(0);
    expect(bytes.length).toBe(100_000);
  });

  test('copies an array that is part of a larger buffer, leaving the rest alone', () => {
    const whole = filled(100_000);
    const given = whole.subarray(0, 50_000);
    const bytes = FabricBytes._unsafe_adoptBytes(given);

    expect(whole.length).toBe(100_000);
    expect(bytes.equals(new FabricBytes(filled(50_000)))).toBe(true);
  });

  test('never takes over an empty array, which may be shared', () => {
    const empty = new Uint8Array(0);

    FabricBytes._unsafe_adoptBytes(empty);

    // A view of a detached buffer cannot be made.
    expect(() => new Uint8Array(empty.buffer)).not.toThrow();
  });

  test('throws an argument error for a non-array', () => {
    expect(() => FabricBytes._unsafe_adoptBytes([1, 2]))
      .toThrow(FabrivalArgumentError);
  });
});

describe('string-taking constructors', () => {
  test('accept a `FabricString` as well as a `string`', () => {
    const tag = new FabricString('Abc@1');

    expect(new FabricSymbol(tag).string).toBe('Abc@1');
    expect(new FabricSymbol('Abc@1').equals(new FabricSymbol(tag))).toBe(true);
  });

  test('throws an argument error for other things', () => {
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

  test('throws an argument error for any other tag, a string included', () => {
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
