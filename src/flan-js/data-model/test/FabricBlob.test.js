import {
  FabricBlob, FabricFunction, FabricHash, FabricInt, FabricIota, FabricPickle,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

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
    expect(() => blob.copyInto([])).toThrow(FlanArgError);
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
    expect(() => blob.copyInto(...args)).toThrow(FlanArgError);
  });

  test('does not expose the internal array', () => {
    const target = new Uint8Array(5);
    blob.copyInto(target);
    target[0] = 99;
    expect(blob.value[0]).toBe(10);
  });
});

describe('slices', () => {
  const LENGTH = 4096;
  const int    = (n) => new FabricInt(BigInt(n));
  const whole  = new FabricBlob(
    Uint8Array.from({ length: LENGTH }, (_unused, i) => (i * 7) & 0xff));
  const slice  = (blob, start, end) =>
    blob['_model_op [..!]'](int(start), int(end));
  const isShared = (blob) => {
    const bytes = blob._unsafe_borrowBuffer();

    return bytes.length !== bytes.buffer.byteLength;
  };

  test('slices of slices are as blobs made otherwise', () => {
    const places = [0, 1, 1023, 1024, 2047, 2048, 2049, 4000, LENGTH];
    let   shared = 0;

    for (const start of places) {
      for (const end of places.filter((n) => n >= start)) {
        const one = slice(whole, start, end);

        for (const from of places.filter((n) => n <= one.length)) {
          for (const to of [from, one.length - 1, one.length]) {
            if (to >= from) {
              const two      = slice(one, from, to);
              const expected = new FabricBlob(
                whole.value.slice(start + from, start + to));

              expect(two.length).toBe(expected.length);
              expect(two.equals(expected)).toBe(true);
              expect(two.compare(expected)).toBe(0);
              expect([...two.value]).toStrictEqual([...expected.value]);
              shared += isShared(two) ? 1 : 0;
            }
          }
        }
      }
    }

    expect(shared).toBeGreaterThan(20);
  });

  test('shares at least half of the storage, and copies less', () => {
    const half = slice(whole, 100, 100 + (LENGTH / 2));

    expect(isShared(half)).toBe(true);
    expect(isShared(slice(half, 0, half.length - 1))).toBe(false);
    expect(isShared(slice(whole, 0, (LENGTH / 2) - 1))).toBe(false);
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
      .toThrow(FlanArgError);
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
    expect(() => new FabricSymbol(123)).toThrow(FlanArgError);
    // @ts-expect-error: a `FabricString` for a symbol's name, on purpose
    expect(() => new FabricSymbol(new FabricString('Abc@1')))
      .toThrow(FlanArgError);
  });
});

describe('tag-taking constructors', () => {
  test('take the tag as a `FabricSymbol`, and keep it', () => {
    const tag   = new FabricSymbol('Abc@1');
    const blob  = new FabricBlob(new Uint8Array([1]));

    expect(new FabricPickle(tag, FabricString.from('x')).tag).toBe(tag);
    expect(new FabricHash(tag, blob).tag).toBe(tag);
  });

  test('throws an argument error for any other tag, a string included', () => {
    const blob = new FabricBlob(new Uint8Array([1]));

    for (const tag of [null, undefined, 'Abc@1', new FabricString('Abc@1')]) {
      // @ts-expect-error: tags which are not symbols, on purpose
      expect(() => new FabricPickle(tag, FabricString.from('x')))
        .toThrow(FlanArgError);
      // @ts-expect-error: tags which are not symbols, on purpose
      expect(() => new FabricHash(tag, blob)).toThrow(FlanArgError);
    }
  });

  test('`FabricString.from()` returns the same instance for a `FabricString`', () => {
    const s = new FabricString('q');
    expect(FabricString.from(s)).toBe(s);
    expect(FabricString.from('q').equals(s)).toBe(true);
    // @ts-expect-error: a bigint for a string, on purpose
    expect(() => FabricString.from(1n)).toThrow(FlanArgError);
  });
});

describe('the model method `op []`', () => {
  const blob = new FabricBlob(new Uint8Array([0, 255, 16]));

  test.each`
    label                  | index   | expected
    ${'the first byte'}    | ${0}    | ${0n}
    ${'a middle byte'}     | ${1}    | ${255n}
    ${'the last byte'}     | ${2}    | ${16n}
    ${'the length'}        | ${3}    | ${null}
    ${'a negative index'}  | ${-1}   | ${null}
  `('gets the byte, or `null` (for `void`) for $label', ({ index, expected }) => {
    const got = blob['_model_op []'](FabricInt.from(index));

    if (expected === null) {
      expect(got).toBeNull();
    } else {
      expect(/** @type {FabricInt} */ (got).value).toBe(expected);
    }
  });

  test('throws for a key that is not an `int`', () => {
    expect(() => blob['_model_op []'](new FabricSymbol('a')))
      .toThrow(new FlanRuntimeError(
        'Index must be an `Int`; got a value of class `Symbol`.'));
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
    ([index, value]) => {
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

  test('`forEach` throws for an argument that cannot be called', () => {
    const blob = new FabricBlob(new Uint8Array([1]));

    expect(() => blob._model_forEach(new FabricSymbol('f'))).toThrow(
      'Argument 1 of `.forEach()` must be a value which can be called; got a'
        + ' value of class `Symbol`.');
  });

  test('`forEach` throws the function\'s count error for one not taking two',
    () => {
      const blob = new FabricBlob(new Uint8Array([1]));
      const one  =
        new FabricFunction(new FabricIota(-5n, 'one'), 1, () => null);

      expect(() => blob._model_forEach(one)).toThrow(
        new FlanRuntimeError('Function `one` takes 1 argument; got 2.'));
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
    ([index, byte]) => body(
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
    ${'a string'}   | ${new FabricString('x')}   | ${'a value of class `String`'}
    ${'256'}        | ${FabricInt.from(256)}     | ${'`256`'}
    ${'-1'}         | ${FabricInt.from(-1)}      | ${'`-1`'}
  `('throws for a result of $label', ({ result, got }) => {
    expect(() => new FabricBlob(new Uint8Array([1]))._model_map(
      fn(() => result))).toThrow(
      new FlanRuntimeError('The result of the function given to `.map()`'
        + ` must be an \`int\` from 0 to 255; got ${got}.`));
  });
});

describe('.checkLength()', () => {
  test('accepts up to the most bytes a blob can hold, and no more', () => {
    expect(FabricBlob.MAX_LENGTH).toBe(4294967295);
    FabricBlob.checkLength(0);
    FabricBlob.checkLength(FabricBlob.MAX_LENGTH);
    expect(() => FabricBlob.checkLength(FabricBlob.MAX_LENGTH + 1)).toThrow(
      new FlanRuntimeError('Blob too long: more than 4294967295 bytes.'));
  });
});

describe('FabricBlob `append` and `concat`', () => {
  const blob = (...bytes) => new FabricBlob(new Uint8Array(bytes));
  const int  = (n) => FabricInt.from(n);

  test('join what they are given, in order', () => {
    expect(blob(1)._model_append([int(2), int(255)])).toStrictEqual(
      blob(1, 2, 255));
    expect(blob(1)._model_concat([blob(2, 3), blob(), blob(4)])).toStrictEqual(
      blob(1, 2, 3, 4));
  });

  test('with nothing to add, are the blob itself', () => {
    const one = blob(1, 2);

    expect(one._model_append([])).toBe(one);
    expect(one._model_concat([])).toBe(one);
    expect(one._model_concat([blob(), blob()])).toBe(one);
  });

  test('leave the blobs which they join as they were', () => {
    const a = blob(1, 2);
    const b = blob(3);

    a._model_concat([b, b]);
    a._model_append([int(4)]);

    expect(a).toStrictEqual(blob(1, 2));
    expect(b).toStrictEqual(blob(3));
  });

  test('say which argument is wrong', () => {
    expect(() => blob()._model_append([int(1), int(256)])).toThrow(
      new FlanRuntimeError(
        'Argument 2 of `.append()` must be from 0 to 255; got `256`.'));
    expect(() => blob()._model_append([int(1), new FabricString('a')])).toThrow(
      new FlanRuntimeError('Argument 2 of `.append()` must be an `Int`; '
        + 'got a value of class `String`.'));
    expect(() => blob()._model_concat([blob(), int(1)])).toThrow(
      new FlanRuntimeError('Argument 2 of `.concat()` must be a `Blob`; '
        + 'got a value of class `Int`.'));
  });

  test('throw for a blob longer than one may be, before making it', () => {
    let half = new FabricBlob(new Uint8Array(2 ** 16));

    while (half.length < (2 ** 31)) {
      half = half._model_concat([half]);
    }

    const rest  = half['_model_op [..]'](int(1));
    const most  = half._model_concat([rest]);
    const error = FlanRuntimeError.blobTooLong(FabricBlob.MAX_LENGTH);

    expect(most.length).toBe(FabricBlob.MAX_LENGTH);
    expect(most['_model_op []'](int(FabricBlob.MAX_LENGTH - 1))?.value)
      .toBe(0n);
    expect(most._model_concat([blob()]).length).toBe(FabricBlob.MAX_LENGTH);
    expect(() => half._model_concat([half])).toThrow(error);
    expect(() => half._model_concat([rest, blob(1)])).toThrow(error);
    expect(() => most._model_append([int(1)])).toThrow(error);
  });
});

describe('a blob made of others', () => {
  /** @typedef {{ blob: FabricBlob, bytes: Uint8Array }} Made */

  /** The most bytes of a piece which is made of two. */
  const MAX_PIECE = 1024;

  const int   = (n) => FabricInt.from(n);
  const asInt = (r) => ((r === null) ? -1 : Number(r.value));
  const from  = (n) => new Map([['from', int(n)]]);
  const slice = (blob, start, end) =>
    blob['_model_op [..!]'](int(start), int(end));

  /**
   * Indicates whether two arrays have the same bytes. (To compare long ones by
   * `expect()` each time would take many seconds.)
   *
   * @param {Uint8Array} a The one.
   * @param {Uint8Array} b The other.
   * @returns {boolean} `true` iff so.
   */
  const isSame = (a, b) =>
    (a.length === b.length) && a.every((byte, i) => byte === b[i]);

  /**
   * Checks that something is so.
   *
   * @param {string} what What it is.
   * @param {*} got What there is.
   * @param {*} expected What there should be.
   */
  const check = (what, got, expected) => {
    if (got !== expected) {
      throw new Error(`${what}: got ${got}, not ${expected}.`);
    }
  };

  /**
   * Checks that a blob does all that one made at once of its bytes does.
   *
   * @param {Made} made The blob.
   */
  const checkAlone = ({ blob, bytes }) => {
    const { length } = bytes;
    const target     = new Uint8Array(length + 2);
    const seen       = [];

    check('length', blob.length, length);
    check('value', isSame(blob.value, bytes), true);
    check('whole', isSame(blob._unsafe_borrowBuffer(), bytes), true);
    check('pieces', isSame(Uint8Array.from(
      blob._unsafe_borrowPieces().flatMap((piece) => [...piece])), bytes),
    true);
    check('count', blob.copyInto(target, 1), length);
    check('copy', isSame(target.slice(1, length + 1), bytes), true);

    blob._model_forEach(new FabricFunction(new FabricIota(-5n, 'f'), 2,
      ([index, byte]) => {
        check('index', Number(/** @type {FabricInt} */ (index).value),
          seen.length);
        seen.push(Number(/** @type {FabricInt} */ (byte).value));
        return null;
      }));
    check('forEach', isSame(Uint8Array.from(seen), bytes), true);

    for (const at of [0, 1, length >> 1, length - 1, length]) {
      check('op []', asInt(blob['_model_op []'](int(at))), bytes[at] ?? -1);
    }

    for (const n of [0, length >> 1, length]) {
      for (const byte of [0, 1, 200]) {
        check('locate', asInt(blob._model_locate(int(byte), from(n))),
          bytes.indexOf(byte, n));
        check('locateLast', asInt(blob._model_locateLast(int(byte), from(n))),
          bytes.subarray(0, n + 1).lastIndexOf(byte));
      }
    }
  };

  /**
   * Checks that a blob stands to another as their bytes do.
   *
   * @param {Made} one The one.
   * @param {Made} other The other.
   */
  const checkBoth = ({ blob, bytes }, { blob: seq, bytes: wanted }) => {
    const last   = bytes.length - wanted.length;
    const count  = Math.min(bytes.length, wanted.length);
    const differ = bytes.findIndex((byte, i) => byte !== wanted[i]);
    const order  = ((differ >= 0) && (differ < count))
      ? (bytes[differ] - wanted[differ])
      : last;
    const places = [];

    for (let at = 0; at <= last; at++) {
      let i = 0;

      while ((i < wanted.length) && (bytes[at + i] === wanted[i])) {
        i++;
      }

      if (i === wanted.length) {
        places.push(at);
      }
    }

    check('equals', blob.equals(seq), order === 0);
    check('compare', Math.sign(blob.compare(seq)), Math.sign(order));
    check('startsWithSeq', blob._model_startsWithSeq(seq).value,
      places[0] === 0);
    check('endsWithSeq', blob._model_endsWithSeq(seq).value,
      (last >= 0) && (places.at(-1) === last));

    for (const n of [0, 1, bytes.length >> 1, bytes.length]) {
      const at = Math.min(n, bytes.length);

      check('locateSeq', asInt(blob._model_locateSeq(seq, from(at))),
        places.find((place) => place >= at) ?? -1);
      check('locateLastSeq', asInt(blob._model_locateLastSeq(seq, from(at))),
        places.findLast((place) => place <= at) ?? -1);
    }
  };

  test('is as one made at once is, after anything', () => {
    let state    = 12345;
    let inPieces = 0;
    let across   = 0;

    const chance = (n) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };

    /** @type {Array<Made>} */
    const all = [{
      blob: new FabricBlob(new Uint8Array(0)), bytes: new Uint8Array(0)
    }];

    for (let i = 0; i < 2000; i++) {
      const one   = all[chance(all.length)];
      const two   = all[chance(all.length)];
      const start = chance(one.bytes.length + 1);
      const end   = start + chance(one.bytes.length - start + 1);

      /** @type {Made} */
      let made;

      switch (chance(5)) {
        case 0: {
          // One made at once, in which the same few bytes come again.
          const length = chance([30, MAX_PIECE + 200][chance(2)]);
          const kinds  = 1 + chance(3);
          const bytes  = Uint8Array.from({ length }, () => chance(kinds));

          made = { blob: new FabricBlob(bytes), bytes };
          break;
        }

        case 1: {
          made = {
            blob:  slice(one.blob, start, end),
            bytes: one.bytes.slice(start, end)
          };
          break;
        }

        case 2: {
          const byte = chance(3);

          made = {
            blob:  one.blob._model_append([int(byte), int(1)]),
            bytes: Uint8Array.from([...one.bytes, byte, 1])
          };
          break;
        }

        default: {
          made = {
            blob:  one.blob._model_concat([two.blob]),
            bytes: Uint8Array.from([...one.bytes, ...two.bytes])
          };
          break;
        }
      }

      if (made.bytes.length > (6 * MAX_PIECE)) {
        continue;
      }

      const lengths = made.blob._testing_pieceLengths();

      // Two pieces which come together are too long to be one.
      check('tight', lengths.every((length, at) =>
        (at === 0) || ((lengths[at - 1] + length) > MAX_PIECE)), true);
      checkAlone(made);
      checkBoth(made, one);
      checkBoth(made, two);
      checkBoth(two, made);
      checkBoth(made, { blob: new FabricBlob(made.bytes), bytes: made.bytes });

      if (lengths.length > 1) {
        // A few bytes across the end of the first piece.
        const to  = lengths[0] + chance(5);
        const seq = {
          blob:  slice(made.blob, Math.max(0, lengths[0] - 3), to),
          bytes: made.bytes.slice(Math.max(0, lengths[0] - 3), to)
        };

        inPieces++;
        across += (seq.blob.length > 3) ? 1 : 0;
        checkAlone(seq);
        checkBoth(made, seq);
      }

      const place = chance(40);

      if (place < all.length) {
        all[place] = made;
      } else {
        all.push(made);
      }
    }

    expect(inPieces).toBeGreaterThan(300);
    expect(across).toBeGreaterThan(200);
  });

  test('is one piece up to a length, however it is made', () => {
    const one = new FabricBlob(Uint8Array.of(1));

    for (const add of [
      (blob) => blob._model_concat([one]),
      (blob) => one._model_concat([blob]),
      (blob) => blob._model_append([int(1)])
    ]) {
      let blob = new FabricBlob(new Uint8Array(0));

      for (let length = 1; length <= (MAX_PIECE + 1); length++) {
        blob = add(blob);
        check('pieces', blob._testing_pieceLengths().length,
          (length <= MAX_PIECE) ? 1 : 2);
      }

      expect(blob.length).toBe(MAX_PIECE + 1);
    }
  });

  test('maps to itself, or to one with what differs', () => {
    const long = new FabricBlob(new Uint8Array(3000));
    const made = long._model_concat([long]);
    const last = made.length - 1;

    /** @type {(changed: number) => FabricBlob} */
    const mapped = (changed) => made._model_map(
      new FabricFunction(new FabricIota(-5n, 'f'), 2, ([index, byte]) =>
        (Number(/** @type {FabricInt} */ (index).value) === changed)
          ? int(9)
          : byte));

    expect(mapped(-1)).toBe(made);

    for (const changed of [0, 3000, last]) {
      expect(isSame(mapped(changed).value, made.value.with(changed, 9)))
        .toBe(true);
    }
  });

  test('shares long pieces, and copies little', () => {
    const long  = new FabricBlob(new Uint8Array(100000));
    const made  = long._model_concat([new FabricBlob(Uint8Array.of(1)), long]);
    const lent  = long._unsafe_borrowBuffer();
    const lents = made._unsafe_borrowPieces();

    expect(lents.length).toBe(3);
    expect(lents[0]).toBe(lent);
    expect(lents[2]).toBe(lent);
  });

  test('has no more in memory than twice what it shows', () => {
    const long = new FabricBlob(new Uint8Array(5000));
    let   rest = long._model_concat([long]);

    while (rest.length > MAX_PIECE) {
      for (const piece of rest._unsafe_borrowPieces()) {
        check('storage', piece.buffer.byteLength <= (2 * piece.length), true);
      }

      rest = slice(rest, 7, rest.length);
    }
  });

  test('lends a range of its bytes with no copy, if one piece has them', () => {
    const long = new FabricBlob(
      Uint8Array.from({ length: 3000 }, (_unused, i) => i & 0xff));
    const made = long._model_concat([long]);
    const lent = long._unsafe_borrowBuffer();

    /** @type {Array<[number, number, boolean]>} */
    const ranges = [
      [0, 3000, true], [3000, 6000, true], [5, 10, true], [3001, 5999, true],
      [2999, 3001, false], [1500, 4500, false], [0, 6000, false],
      [6000, 6000, true]
    ];

    for (const [start, end, shared] of ranges) {
      const got = made._unsafe_borrowBuffer(start, end);

      expect(isSame(got, made.value.slice(start, end))).toBe(true);
      expect(got.buffer === lent.buffer).toBe(shared);
    }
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
      .toThrow(new FlanRuntimeError(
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
      .toThrow(new FlanRuntimeError(
        'Argument 1 of `.locate()` must be from 0 to 255; got `256`.'));
    expect(() => blob._model_locate(new FabricString('a')))
      .toThrow(FlanRuntimeError);
    expect(() => blob._model_locateSeq(FabricInt.from(1)))
      .toThrow(FlanRuntimeError);
  });
});
