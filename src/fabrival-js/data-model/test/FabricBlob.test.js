import {
  FabricBlob, FabricFunction, FabricHash, FabricInstance, FabricInt,
  FabricIota, FabricString, FabricSymbol
} from '@this/data-model';
import { FabrivalArgError, FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

describe('FabricBlob.copyInto()', () => {
  const blob = new FabricBlob(new Uint8Array([10, 20, 30, 40, 50]));

  test('copies everything by default', () => {
    const target = new Uint8Array(5);
    expect(blob.copyInto(target)).toBe(5);
    expect([...target]).toStrictEqual([10, 20, 30, 40, 50]);
  });

  test('honors the target offset and the slice', () => {
    const target = new Uint8Array([0, 0, 0, 0, 0, 0]);
    expect(blob.copyInto(target, 2, 1, 4)).toBe(3);
    expect([...target]).toStrictEqual([0, 0, 20, 30, 40, 0]);
  });

  test('copies an empty slice as zero bytes', () => {
    const target = new Uint8Array(1);
    expect(blob.copyInto(target, 0, 2, 2)).toBe(0);
    expect([...target]).toStrictEqual([0]);
  });

  test('throws an argument error for a non-array target', () => {
    // @ts-expect-error: an empty array for a `Uint8Array`, on purpose
    expect(() => blob.copyInto([])).toThrow(FabrivalArgError);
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
    // @ts-expect-error: argument lists of wrong lengths and values, on purpose
    expect(() => blob.copyInto(...args)).toThrow(FabrivalArgError);
  });

  test('does not expose the internal array', () => {
    const target = new Uint8Array(5);
    blob.copyInto(target);
    target[0] = 99;
    expect(blob.value[0]).toBe(10);
  });
});

describe('FabricBlob._unsafe_borrowBuffer()', () => {
  test('returns the same array on every call, holding the value\'s bytes', () => {
    const given = new Uint8Array([1, 2, 3]);
    const blob  = new FabricBlob(given);
    const got   = blob._unsafe_borrowBuffer();

    expect(got).toBe(blob._unsafe_borrowBuffer());
    expect(got).not.toBe(given);
    expect([...got]).toStrictEqual([1, 2, 3]);
  });

  test('returns the buffer itself, so that a write to it changes the value (the hazard its name warns of)', () => {
    const blob    = new FabricBlob(new Uint8Array([1, 2, 3]));
    const buffer  = blob._unsafe_borrowBuffer();

    try {
      buffer[0] = 99;
      expect(blob.value[0]).toBe(99);
      expect(blob.equals(new FabricBlob(new Uint8Array([1, 2, 3]))))
        .toBe(false);
    } finally {
      buffer[0] = 1;
    }

    expect(blob.equals(new FabricBlob(new Uint8Array([1, 2, 3]))))
      .toBe(true);
  });
});

describe('an empty blob', () => {
  test('gives out a new empty array from `value` each time', () => {
    const a = new FabricBlob(new Uint8Array(0));
    const b = new FabricBlob(new Uint8Array(0));

    expect(a.value).not.toBe(b.value);
    expect(a.value).not.toBe(a.value);
    expect(a.value.length).toBe(0);
    expect(a.equals(b)).toBe(true);
    expect(a.copyInto(new Uint8Array(4))).toBe(0);
  });
});

describe('FabricBlob._unsafe_adoptBuffer()', () => {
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
    const blob = FabricBlob._unsafe_adoptBuffer(given);

    expect(blob.equals(new FabricBlob(filled(length)))).toBe(true);

    // The given array is either detached (and so empty) or not the value's
    // buffer.
    for (let i = 0; i < given.length; i++) {
      given[i] = 7;
    }

    expect(blob.equals(new FabricBlob(filled(length)))).toBe(true);
  });

  test('takes over a large array\'s whole buffer, detaching the given array', () => {
    const given = filled(100_000);
    const blob = FabricBlob._unsafe_adoptBuffer(given);

    expect(given.length).toBe(0);
    expect(given.buffer.byteLength).toBe(0);
    expect(blob.length).toBe(100_000);
  });

  test('copies an array that is part of a larger buffer, leaving the rest alone', () => {
    const whole = filled(100_000);
    const given = whole.subarray(0, 50_000);
    const blob = FabricBlob._unsafe_adoptBuffer(given);

    expect(whole.length).toBe(100_000);
    expect(blob.equals(new FabricBlob(filled(50_000)))).toBe(true);
  });

  test('never takes over an empty array, which may be shared', () => {
    const empty = new Uint8Array(0);

    FabricBlob._unsafe_adoptBuffer(empty);

    // A view of a detached buffer cannot be made.
    expect(() => new Uint8Array(empty.buffer)).not.toThrow();
  });

  test('throws an argument error for a non-array', () => {
    // @ts-expect-error: an array of numbers for a `Uint8Array`, on purpose
    expect(() => FabricBlob._unsafe_adoptBuffer([1, 2]))
      .toThrow(FabrivalArgError);
  });
});

describe('string-taking constructors', () => {
  test('take a JS `string`', () => {
    expect(new FabricSymbol('Abc@1').string).toBe('Abc@1');
    expect(new FabricSymbol('Abc@1').equals(new FabricSymbol('Abc@1')))
      .toBe(true);
  });

  test('throws an argument error for other things', () => {
    // @ts-expect-error: a number for a symbol's name, on purpose
    expect(() => new FabricSymbol(123)).toThrow(FabrivalArgError);
    // @ts-expect-error: a `FabricString` for a symbol's name, on purpose
    expect(() => new FabricSymbol(new FabricString('Abc@1')))
      .toThrow(FabrivalArgError);
  });
});

describe('tag-taking constructors', () => {
  test('take the tag as a `FabricSymbol`, and keep it', () => {
    const tag   = new FabricSymbol('Abc@1');
    const blob  = new FabricBlob(new Uint8Array([1]));

    expect(new FabricInstance(tag, FabricString.from('x')).tag).toBe(tag);
    expect(new FabricHash(tag, blob).tag).toBe(tag);
  });

  test('throws an argument error for any other tag, a string included', () => {
    const blob = new FabricBlob(new Uint8Array([1]));

    for (const tag of [null, undefined, 'Abc@1', new FabricString('Abc@1')]) {
      // @ts-expect-error: tags which are not symbols, on purpose
      expect(() => new FabricInstance(tag, FabricString.from('x')))
        .toThrow(FabrivalArgError);
      // @ts-expect-error: tags which are not symbols, on purpose
      expect(() => new FabricHash(tag, blob)).toThrow(FabrivalArgError);
    }
  });

  test('`FabricString.from()` returns the same instance for a `FabricString`', () => {
    const s = new FabricString('q');
    expect(FabricString.from(s)).toBe(s);
    expect(FabricString.from('q').equals(s)).toBe(true);
    // @ts-expect-error: a bigint for a string, on purpose
    expect(() => FabricString.from(1n)).toThrow(FabrivalArgError);
  });
});

describe('the model method `op ?[]`', () => {
  const blob = new FabricBlob(new Uint8Array([0, 255, 16]));

  test.each`
    label                  | index   | expected
    ${'the first byte'}    | ${0}    | ${0n}
    ${'a middle byte'}     | ${1}    | ${255n}
    ${'the last byte'}     | ${2}    | ${16n}
    ${'the length'}        | ${3}    | ${null}
    ${'a negative index'}  | ${-1}   | ${null}
  `('gets the byte, or `null` (for `void`) for $label', ({ index, expected }) => {
    const got = blob['_model_op ?[]'](FabricInt.from(index));

    if (expected === null) {
      expect(got).toBeNull();
    } else {
      expect(/** @type {FabricInt} */ (got).value).toBe(expected);
    }
  });

  test('throws `op []`\'s error for a key that is not an `int`', () => {
    expect(() => blob['_model_op ?[]'](new FabricSymbol('a')))
      .toThrow(new FabrivalRuntimeError(
        'Index must be an `int`; got a value of type `symbol`.'));
  });
});

describe('the model methods `keys` and `forEach`', () => {
  /**
   * Makes a function of two arguments which records each call.
   *
   * @param {Array<Array<bigint>>} calls Where to record the calls.
   * @returns {FabricFunction} The function.
   */
  const recorder = (calls) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    (index, value) => {
      calls.push([
        /** @type {FabricInt} */ (index).value,
        /** @type {FabricInt} */ (value).value
      ]);
      return null;
    });

  test.each`
    label        | bytes
    ${'empty'}   | ${[]}
    ${'one'}     | ${[7]}
    ${'several'} | ${[0, 255, 16]}
  `('$label', ({ bytes }) => {
    const blob  = new FabricBlob(new Uint8Array(bytes));
    const keys  = blob._model_keys();
    const calls = [];

    expect(keys.length).toBe(bytes.length);

    for (let i = 0; i < bytes.length; i++) {
      const key =
        /** @type {FabricInt} */ (keys['_model_op []'](FabricInt.from(i)));

      expect(key.value).toBe(BigInt(i));
    }

    expect(blob._model_forEach(recorder(calls))).toBeNull();
    expect(calls).toStrictEqual(
      bytes.map((b, i) => [BigInt(i), BigInt(b)]));
  });

  test('`forEach` rejects an argument that is not a function', () => {
    const blob = new FabricBlob(new Uint8Array([1]));

    expect(() => blob._model_forEach(new FabricSymbol('f'))).toThrow(
      new FabrivalRuntimeError('Argument 1 of `.forEach()` must be an object'
        + ' of class `Function`; got a value of type `symbol`.'));
  });

  test('`forEach` throws the function\'s count error for one not taking two',
    () => {
      const blob = new FabricBlob(new Uint8Array([1]));
      const one  =
        new FabricFunction(new FabricIota(-5n, 'one'), 1, () => null);

      expect(() => blob._model_forEach(one)).toThrow(
        new FabrivalRuntimeError('Function `one` takes 1 argument; got 2.'));
    });
});

describe('the model method `map`', () => {
  /**
   * Makes a function of two arguments from a JS function of the index and
   * the byte (both `number`s).
   *
   * @param {function(number, number): ?BaseFabricValue} body The body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    (index, byte) => body(
      Number(/** @type {FabricInt} */ (index).value),
      Number(/** @type {FabricInt} */ (byte).value)));

  test('maps each byte', () => {
    const calls  = [];
    const result = new FabricBlob(new Uint8Array([1, 2, 255]))._model_map(
      fn((index, byte) => {
        calls.push([index, byte]);
        return FabricInt.from(255 - byte);
      }));

    expect(calls).toStrictEqual([[0, 1], [1, 2], [2, 255]]);
    expect(Array.from(/** @type {FabricBlob} */ (result).value))
      .toStrictEqual([254, 253, 0]);
  });

  test('is the blob itself when every result is its byte', () => {
    const blob = new FabricBlob(new Uint8Array([0, 255]));

    expect(blob._model_map(fn((index_unused, byte) => FabricInt.from(byte))))
      .toBe(blob);
  });

  test.each`
    label           | result                     | got
    ${'`void`'}     | ${null}                    | ${'`void`'}
    ${'a string'}   | ${new FabricString('x')}   | ${'`string`'}
    ${'256'}        | ${FabricInt.from(256)}     | ${'`256`'}
    ${'-1'}         | ${FabricInt.from(-1)}      | ${'`-1`'}
  `('rejects a result of $label', ({ result, got }) => {
    expect(() => new FabricBlob(new Uint8Array([1]))._model_map(
      fn(() => result))).toThrow(
      new FabrivalRuntimeError('The result of the function given to `.map()`'
        + ` must be an \`int\` from 0 to 255; got ${got}.`));
  });
});

describe('FabricBlob search methods', () => {
  const blob  = new FabricBlob(new Uint8Array([1, 2, 1, 2]));
  const asInt = (r) => ((r === null) ? null : Number(r.value));
  const from  = (n) => new Map([['from', FabricInt.from(n)]]);
  const sub   = (...bytes) => new FabricBlob(new Uint8Array(bytes));

  test('`locate` and `locateLast`', () => {
    expect(asInt(blob._model_locate(FabricInt.from(2)))).toBe(1);
    expect(asInt(blob._model_locateLast(FabricInt.from(2)))).toBe(3);
    expect(asInt(blob._model_locate(FabricInt.from(1), from(1)))).toBe(2);
    expect(asInt(blob._model_locateLast(FabricInt.from(2), from(2))))
      .toBe(1);
    expect(blob._model_locate(FabricInt.from(9))).toBeNull();
    expect(sub()._model_locateLast(FabricInt.from(1))).toBeNull();
  });

  test('`locateSeq` and `locateLastSeq`', () => {
    expect(asInt(blob._model_locateSeq(sub(1, 2)))).toBe(0);
    expect(asInt(blob._model_locateLastSeq(sub(1, 2)))).toBe(2);
    expect(asInt(blob._model_locateSeq(sub(1, 2), from(1)))).toBe(2);
    expect(asInt(blob._model_locateLastSeq(sub(1, 2), from(1)))).toBe(0);
    expect(asInt(blob._model_locateSeq(sub(), from(9)))).toBe(4);
    expect(blob._model_locateSeq(sub(2, 2))).toBeNull();
  });

  test('`from` must not be negative', () => {
    expect(() => blob._model_locateLast(FabricInt.from(1), from(-1)))
      .toThrow(new FabrivalRuntimeError(
        'Keyword argument `from` must not be negative; got `-1`.'));
  });

  test('the ends', () => {
    expect(blob._model_startsWith(FabricInt.from(1)).value).toBe(true);
    expect(blob._model_endsWith(FabricInt.from(1)).value).toBe(false);
    expect(blob._model_startsWithSeq(sub(1, 2, 1)).value).toBe(true);
    expect(blob._model_endsWithSeq(sub(9, 1, 2, 1, 2)).value).toBe(false);
    expect(sub()._model_startsWith(FabricInt.from(0)).value).toBe(false);
  });

  test('a byte out of range, or not an `int`, is an error', () => {
    expect(() => blob._model_locate(FabricInt.from(256)))
      .toThrow(new FabrivalRuntimeError(
        'Argument 1 of `.locate()` must be from 0 to 255; got `256`.'));
    expect(() => blob._model_locate(new FabricString('a')))
      .toThrow(FabrivalRuntimeError);
    expect(() => blob._model_locateSeq(FabricInt.from(1)))
      .toThrow(FabrivalRuntimeError);
  });
});
