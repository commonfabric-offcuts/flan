import {
  BaseFabricValue, FabricArray, FabricBlob, FabricBoolean, FabricChar,
  FabricFloat, FabricFunction, FabricHash, FabricInt, FabricIota,
  FabricMessage, FabricNull, FabricPickle, FabricQuant, FabricRecord,
  FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { FlanText } from '@this/text-syntax';
import { Utf8 } from '@this/util';

import { ByteSink } from '#p/ByteSink';

/** The text of a split surrogate pair, `d83d` and then `de00`. */
const SPLIT_PAIR = FlanText.join('\ud83d', '\ude00');

const hex    = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const stream = (value) => hex(Fid1.streamOf(value)).replace(/(..)/g, '$1 ').trim();
const blob   = (...b) => new FabricBlob(new Uint8Array(b));
const str    = (s) => new FabricString(s);
const sym    = (s) => new FabricSymbol(s);
const int    = (n) => new FabricInt(n);
const float  = (n) => new FabricFloat(n);
const hole   = (count = 1) => ({ holeCount: count });
const arr    = (...items) => {
  const builder = new FabricArray.Builder();
  for (const item of items) {
    if (item instanceof BaseFabricValue) {
      builder.addElement(item);
    } else {
      builder.addHoles(item.holeCount);
    }
  }
  return builder.build();
};
const rec    = (entries) => new FabricRecord(Object.entries(entries));
const inst   = (tag, payload) => new FabricPickle(sym(tag), payload);
const quant  = (unit, value) => new FabricQuant(sym(unit), value);
const msg    = (name, args, keywords = {}) =>
  new FabricMessage(sym(name), arr(...args), rec(keywords));
const keyPairPickle = (algorithm, publicKey, privateKey) => inst('KeyPair@1',
  rec({ algorithm: str(algorithm), privateKey, publicKey }));
/**
 * Makes a pickle tagged `Unavailable@1`.
 *
 * @param {string} reason The reason.
 * @param {?string} [errorKind] The error kind, if any.
 * @param {?string} [message] The message, if any.
 * @returns {FabricPickle} The pickle.
 */
const unavailablePickle = (reason, errorKind = null, message = null) => {
  const entries = { reason: str(reason) };
  if (errorKind !== null) {
    entries.errorKind = str(errorKind);
  }
  if (message !== null) {
    entries.message = str(message);
  }
  return inst('Unavailable@1', rec(entries));
};

beforeAll(async () => {
  BaseFabricValue.registerHashAlgorithm(Fid1);
  await Sha256.init();
});

describe('Fid1', () => {
  test('registers as the `fid1` algorithm, repeatably', () => {
    expect(Fid1.NAME).toBe('fid1');
    expect(BaseFabricValue.HASH_ALGORITHMS).toContain('fid1');
    expect(() => BaseFabricValue.registerHashAlgorithm(Fid1)).not.toThrow();
  });

  // Section 7 of the hash byte format specification, with the section
  // number in the name. `labs`' `number` is `float` here, so `42.`.
  test.each`
    section   | value                                                            | expected
    ${'7.1'}  | ${FabricNull.INSTANCE}                                           | ${'20'}
    ${'7.2'}  | ${FabricBoolean.TRUE}                                            | ${'22 01'}
    ${'7.3'}  | ${FabricBoolean.FALSE}                                           | ${'22 00'}
    ${'7.4'}  | ${float(42)}                                                     | ${'23 40 45 00 00 00 00 00 00'}
    ${'7.5'}  | ${float(0)}                                                      | ${'23 00 00 00 00 00 00 00 00'}
    ${'7.5'}  | ${float(-0)}                                                     | ${'23 80 00 00 00 00 00 00 00'}
    ${'7.6'}  | ${str('hello')}                                                  | ${'24 05 68 65 6c 6c 6f'}
    ${'7.7'}  | ${str('')}                                                       | ${'24 00'}
    ${'7.8'}  | ${FabricUndefined.INSTANCE}                                      | ${'21'}
    ${'7.9'}  | ${quant('epochNsec', int(0n))}                                   | ${'27 01 00'}
    ${'7.10'} | ${quant('epochDay', int(42n))}                                   | ${'28 01 2a'}
    ${'7.11'} | ${new FabricHash(sym('fid1'), blob(0xde, 0xad, 0xbe, 0xef))}     | ${'29 24 04 66 69 64 31 04 de ad be ef'}
    ${'7.13'} | ${keyPairPickle('Ed25519', blob(0xde, 0xad), blob(0xbe, 0xef, 0x01))}   | ${'12 24 09 4b 65 79 50 61 69 72 40 31 11 24 09 61 6c 67 6f 72 69 74 68 6d 24 07 45 64 32 35 35 31 39 24 0a 70 72 69 76 61 74 65 4b 65 79 25 03 be ef 01 24 09 70 75 62 6c 69 63 4b 65 79 25 02 de ad 00'}
    ${'7.14'} | ${arr(float(1), hole(), float(3))}                                | ${'10 23 3f f0 00 00 00 00 00 00 01 01 23 40 08 00 00 00 00 00 00 00'}
    ${'7.15'} | ${arr()}                                                         | ${'10 00'}
    ${'7.16'} | ${rec({ a: float(1), b: float(2) })}                             | ${'11 24 01 61 23 3f f0 00 00 00 00 00 00 24 01 62 23 40 00 00 00 00 00 00 00 00'}
    ${'7.17'} | ${rec({})}                                                       | ${'11 00'}
    ${'7.18'} | ${arr(float(1), FabricUndefined.INSTANCE, float(3))}             | ${'10 23 3f f0 00 00 00 00 00 00 21 23 40 08 00 00 00 00 00 00 00'}
    ${'7.18'} | ${arr(float(1), FabricNull.INSTANCE, float(3))}                  | ${'10 23 3f f0 00 00 00 00 00 00 20 23 40 08 00 00 00 00 00 00 00'}
    ${'7.20'} | ${unavailablePickle('error', 'network', 'boom')}                 | ${'12 24 0d 55 6e 61 76 61 69 6c 61 62 6c 65 40 31 11 24 09 65 72 72 6f 72 4b 69 6e 64 24 07 6e 65 74 77 6f 72 6b 24 07 6d 65 73 73 61 67 65 24 04 62 6f 6f 6d 24 06 72 65 61 73 6f 6e 24 05 65 72 72 6f 72 00'}
    ${'7.20'} | ${unavailablePickle('pending')}                                  | ${'12 24 0d 55 6e 61 76 61 69 6c 61 62 6c 65 40 31 11 24 06 72 65 61 73 6f 6e 24 07 70 65 6e 64 69 6e 67 00'}
    ${'7.22'} | ${quant('durationNsec', int(42n))}                               | ${'2e 01 2a'}
    ${'7.23'} | ${quant('durationDay', int(7n))}                                 | ${'2f 01 07'}
  `('produces the stream of example $section', ({ value, expected }) => {
    expect(stream(value)).toBe(expected);
  });

  test.each`
    label                    | value                                                     | expected
    ${'int 0'}               | ${int(0n)}                                                | ${'26 01 00'}
    ${'int 127'}             | ${int(127n)}                                              | ${'26 01 7f'}
    ${'int 128'}             | ${int(128n)}                                              | ${'26 02 00 80'}
    ${'int -1'}              | ${int(-1n)}                                               | ${'26 01 ff'}
    ${'int -129'}            | ${int(-129n)}                                             | ${'26 02 ff 7f'}
    ${'float NaN'}           | ${float(NaN)}                                             | ${'23 7f f8 00 00 00 00 00 00'}
    ${'float +Infinity'}     | ${float(Infinity)}                                        | ${'23 7f f0 00 00 00 00 00 00'}
    ${'float -Infinity'}     | ${float(-Infinity)}                                       | ${'23 ff f0 00 00 00 00 00 00'}
    ${'blob empty'}          | ${blob()}                                                 | ${'25 00'}
    ${'blob'}                | ${blob(1, 2, 3)}                                          | ${'25 03 01 02 03'}
    ${'hash of no bytes'}    | ${new FabricHash(sym('fid1'), blob())}                    | ${'29 24 04 66 69 64 31 00'}
    ${'symbol'}              | ${new FabricSymbol('foo')}                                | ${'2a 24 03 66 6f 6f'}
    ${'pickle'}              | ${new FabricPickle(sym('Map@1'), arr())}                  | ${'12 24 05 4d 61 70 40 31 10 00'}
    ${'lone surrogate'}      | ${str('\ud800')}                                          | ${'24 03 ed a0 80'}
    ${'supplementary'}       | ${str('\u{1f600}')}                                       | ${'24 04 f0 9f 98 80'}
    ${'leading holes'}       | ${arr(hole(), hole(), int(1n))}                           | ${'10 01 02 26 01 01 00'}
    ${'trailing holes'}      | ${arr(int(1n), hole(), hole(2))}                          | ${'10 26 01 01 01 03 00'}
    ${'only holes'}          | ${arr(hole())}                                            | ${'10 01 01 00'}
  `('produces the stream for $label', ({ value, expected }) => {
    expect(stream(value)).toBe(expected);
  });

  test('coalesces hole runs and writes long counts as LEB128', () => {
    expect(stream(arr(hole(100), hole(200), int(1n))))
      .toBe('10 01 ac 02 26 01 01 00');
  });

  test.each`
    label                 | value
    ${'string'}           | ${str(SPLIT_PAIR)}
    ${'long string'}      | ${str(`${'a'.repeat(100_000)}${SPLIT_PAIR}`)}
    ${'symbol'}           | ${sym(SPLIT_PAIR)}
    ${'record key'}       | ${rec({ [SPLIT_PAIR]: int(1n) })}
    ${'pickle tag'}       | ${inst(SPLIT_PAIR, int(1n))}
    ${'hash tag'}         | ${new FabricHash(sym(SPLIT_PAIR), blob(1))}
    ${'quant unit'}       | ${quant(SPLIT_PAIR, int(1n))}
    ${'message name'}     | ${msg(SPLIT_PAIR, [])}
    ${'keyword'}          | ${msg('m', [], { [SPLIT_PAIR]: int(1n) })}
    ${'string within'}    | ${arr(int(1n), rec({ a: arr(str(SPLIT_PAIR)) }))}
  `('refuses a split surrogate pair: $label', ({ value }) => {
    expect(() => Fid1.hash(value)).toThrow(new FlanRuntimeError(
      'Cannot hash a string with a split surrogate pair with `fid1`.'));
  });

  test('encodes a lead surrogate, `U+FFFF`, and a trail one as those three', () => {
    const text = FlanText.fromUtf16('\ud83d\uffff\ude00');

    expect(stream(str(text))).toBe('24 09 ed a0 bd ef bf bf ed b8 80');
    expect(stream(str(`${'a'.repeat(55)}${text}`)).slice(0, 5)).toBe('24 40');
    expect(stream(str(`${'a'.repeat(56)}${text}`)).slice(0, 2)).toBe('f0');
  });

  test('writes strings of up to 64 UTF-8 bytes directly and longer ones hashed', () => {
    const s64  = 'a'.repeat(64);
    const s65  = 'a'.repeat(65);
    const want = hex(Sha256.digest(Utf8.encode(s65)));

    expect(hex(Fid1.streamOf(str(s64)))).toBe(`2440${'61'.repeat(64)}`);
    expect(hex(Fid1.streamOf(str(s65)))).toBe(`f0${want}`);

    // The threshold is the byte length, not the code unit length: 22
    // three-byte characters are 66 bytes.
    const s22 = '€'.repeat(22);
    expect(hex(Fid1.streamOf(str(s22)))).toBe(`f0${hex(Sha256.digest(Utf8.encode(s22)))}`);
    expect(hex(Fid1.streamOf(str('€'.repeat(21))))).toBe(`243f${'e282ac'.repeat(21)}`);
  });

  test('applies the string forms to keys, tags, and the other string fields', () => {
    const long = 'k'.repeat(65);
    const want = hex(Sha256.digest(Utf8.encode(long)));

    expect(hex(Fid1.streamOf(rec({ [long]: int(1n) })))).toBe(`11f0${want}26010100`);
    expect(hex(Fid1.streamOf(new FabricPickle(sym(long), int(1n))))).toBe(`12f0${want}260101`);
    expect(hex(Fid1.streamOf(new FabricSymbol(long)))).toBe(`2af0${want}`);
  });

  test('sorts record keys by code point, not by UTF-16 code unit', () => {
    // U+E000 sorts before U+10000 in UTF-8 but after it in UTF-16.
    const value = rec({ '\u{10000}': int(1n), '': int(2n) });

    expect(stream(value))
      .toBe('11 24 03 ee 80 80 26 01 02 24 04 f0 90 80 80 26 01 01 00');
  });

  test('hashes to a `hash` value tagged `fid1`', () => {
    const value = str('hello');
    const hash  = Fid1.hash(value);

    expect(hash).toBeInstanceOf(FabricHash);
    expect(hash.tag).toBeInstanceOf(FabricSymbol);
    expect(hash.tag.string).toBe('fid1');
    expect(Fid1.hash(int(1n)).tag).toBe(hash.tag);
    expect(hex(hash.blob.value))
      .toBe(hex(Sha256.digest(Fid1.streamOf(value))));
    expect(hex(Fid1.digestOf(value))).toBe(hex(hash.blob.value));
    expect(hash.equals(value.hash('fid1'))).toBe(true);
    expect(hash.equals(value._model_hash(sym('fid1')))).toBe(true);
  });

  test('throws an argument error for a non-value', () => {
    // @ts-expect-error: a string for a value, on purpose
    expect(() => Fid1.streamOf('hello')).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => Fid1.hash(null)).toThrow(FlanArgError);
  });

  test.each`
    value       | bytes
    ${0}        | ${'82 01 00'}
    ${0x61}     | ${'82 01 61'}
    ${0x80}     | ${'82 02 00 80'}
    ${0xd800}   | ${'82 03 00 d8 00'}
    ${0x10ffff} | ${'82 03 10 ff ff'}
  `('hashes the `char` of $value by its number, under a tag byte of its own', ({ value, bytes }) => {
    expect(stream(new FabricChar(value))).toBe(bytes);
  });

  test('hashes a `quant` under a standard quant unit with an `int` value in its unit\'s form', () => {
    expect(stream(quant('durationDay', int(-1n)))).toBe('2f 01 ff');
    expect(stream(quant('epochNsec', int(1n)))).toBe('27 01 01');
    expect(stream(arr(quant('epochNsec', int(1n))))).toBe('10 27 01 01 00');
    expect(stream(quant('durationNsec', int(128n)))).toBe('2e 02 00 80');
  });

  test.each`
    value                                         | expected
    ${quant('epochDay', float(7))}                | ${'30 24 08 65 70 6f 63 68 44 61 79 23 40 1c 00 00 00 00 00 00'}
    ${quant('epochDay', float(NaN))}              | ${'30 24 08 65 70 6f 63 68 44 61 79 23 7f f8 00 00 00 00 00 00'}
    ${quant('epochDay@1', int(7n))}               | ${'30 24 0a 65 70 6f 63 68 44 61 79 40 31 26 01 07'}
    ${quant('EpochDay', int(7n))}                 | ${'30 24 08 45 70 6f 63 68 44 61 79 26 01 07'}
    ${quant('x', int(-1n))}                       | ${'30 24 01 78 26 01 ff'}
    ${quant('m', int(3n))}                        | ${'30 24 01 6d 26 01 03'}
    ${quant('epochDay', float(42))}               | ${'30 24 08 65 70 6f 63 68 44 61 79 23 40 45 00 00 00 00 00 00'}
    ${quant('x', float(0))}                       | ${'30 24 01 78 23 00 00 00 00 00 00 00 00'}
    ${quant('x', float(-0))}                      | ${'30 24 01 78 23 80 00 00 00 00 00 00 00'}
    ${quant('', float(Infinity))}                 | ${'30 24 00 23 7f f0 00 00 00 00 00 00'}
    ${arr(quant('x', int(1n)), int(1n))}          | ${'10 30 24 01 78 26 01 01 26 01 01 00'}
  `('hashes any other `quant` as its tag byte, its unit, and its value: $expected', ({ value, expected }) => {
    expect(stream(value)).toBe(expected);
  });

  test.each`
    value                                                 | expected
    ${msg('m', [int(1n)])}                                | ${'13 24 01 6d 10 26 01 01 00 11 00'}
    ${msg('m', [])}                                       | ${'13 24 01 6d 10 00 11 00'}
    ${msg('', [], { k: int(1n) })}                        | ${'13 24 00 10 00 11 24 01 6b 26 01 01 00'}
    ${msg('m', [msg('n', [])])}                           | ${'13 24 01 6d 10 13 24 01 6e 10 00 11 00 00 11 00'}
    ${msg('m', [], { a: msg('n', [int(2n)]) })}           | ${'13 24 01 6d 10 00 11 24 01 61 13 24 01 6e 10 26 01 02 00 11 00 00'}
    ${arr(msg('m', []), int(1n))}                         | ${'10 13 24 01 6d 10 00 11 00 26 01 01 00'}
    ${inst('T@1', msg('m', []))}                          | ${'12 24 03 54 40 31 13 24 01 6d 10 00 11 00'}
  `('hashes a message as its tag byte, its name, and its arguments as an array and a record: $expected', ({ value, expected }) => {
    expect(stream(value)).toBe(expected);
  });

  test('feeds a message\'s name as a string: directly up to 64 UTF-8 bytes, and hashed past that', () => {
    const name64 = 'n'.repeat(64);
    const name65 = 'n'.repeat(65);

    expect(hex(Fid1.streamOf(msg(name64, []))))
      .toBe(`132440${hex(Utf8.encode(name64))}10001100`);
    expect(hex(Fid1.streamOf(msg(name65, []))))
      .toBe(`13f0${hex(Sha256.digest(Utf8.encode(name65)))}10001100`);
  });

  test('feeds the unit as a hash value\'s tag is fed: directly up to 64 UTF-8 bytes, and hashed past that', () => {
    for (const unit of ['u'.repeat(64), '€'.repeat(21)]) {
      const bytes = Utf8.encode(unit);

      expect(hex(Fid1.streamOf(quant(unit, int(1n)))))
        .toBe(`3024${hex([bytes.length])}${hex(bytes)}260101`);
    }

    for (const unit of ['u'.repeat(65), 'u'.repeat(100), '€'.repeat(22)]) {
      const want = hex(Sha256.digest(Utf8.encode(unit)));

      expect(hex(Fid1.streamOf(quant(unit, int(1n))))).toBe(`30f0${want}260101`);
      expect(hex(Fid1.streamOf(new FabricHash(sym(unit), blob()))))
        .toBe(`29f0${want}00`);
    }
  });

  test('feeds a `float` value exactly as a `float` standing alone: one NaN, and a signed zero', () => {
    // The stream of `#quant(x: <v>)` after its `30 24 01 78`.
    const valueStream = (v) => hex(Fid1.streamOf(quant('x', v))).slice(8);
    const otherNaN    =
      new Float64Array(new BigUint64Array([0xfff8_0000_0000_0001n]).buffer)[0];

    expect(valueStream(float(NaN))).toBe(hex(Fid1.streamOf(float(NaN))));
    expect(valueStream(float(otherNaN))).toBe('237ff8000000000000');
    expect(valueStream(float(-0))).toBe(hex(Fid1.streamOf(float(-0))));
    expect(valueStream(float(-0))).toBe('238000000000000000');
    expect(valueStream(float(0))).toBe('230000000000000000');
  });

  test('hashes a pickle under any tag as a pickle, the FVJ1 tags of the standard quant units included', () => {
    expect(stream(inst('EpochDay@1', int(7n))))
      .toBe('12 24 0a 45 70 6f 63 68 44 61 79 40 31 26 01 07');
    expect(stream(inst('EpochDay@1', str('x'))))
      .toBe('12 24 0a 45 70 6f 63 68 44 61 79 40 31 24 01 78');
    expect(stream(inst('DurationNsec@1', arr())))
      .toBe('12 24 0e 44 75 72 61 74 69 6f 6e 4e 73 65 63 40 31 10 00');
    expect(stream(inst('Bytes@1', int(1n))))
      .toBe('12 24 07 42 79 74 65 73 40 31 26 01 01');
  });

  test('hashes a pickle under `KeyPair@1` or `Unavailable@1` as any pickle, whatever its payload', () => {
    expect(stream(inst('KeyPair@1', int(1n))))
      .toBe('12 24 09 4b 65 79 50 61 69 72 40 31 26 01 01');
    expect(stream(inst('Unavailable@1', rec({ x: str('') }))))
      .toBe('12 24 0d 55 6e 61 76 61 69 6c 61 62 6c 65 40 31 11 24 01 78 24 00 00');
  });

  test('`hash()` checks the algorithm name', () => {
    expect(() => str('x').hash('md5')).toThrow(FlanRuntimeError);
    expect(() => str('x').hash('md5')).toThrow('Unknown hash algorithm: `md5`.');
    // @ts-expect-error: a number for a string, on purpose
    expect(() => str('x').hash(1)).toThrow(FlanArgError);
  });
});

/**
 * Encodes text as WTF-8 by the definition, a code point at a time.
 *
 * @param {string} text The text, with no split surrogate pair.
 * @returns {Array<number>} The bytes.
 */
function referenceWtf8(text) {
  const result = [];

  // `for...of` yields each code point, an unpaired surrogate as its own.
  for (const char of /** @type {string} */ (FlanText.toUtf16ElseNull(text))) {
    const cp = char.codePointAt(0) ?? 0;

    if (cp < 0x80) {
      result.push(cp);
    } else if (cp < 0x800) {
      result.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      result.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f));
    } else {
      result.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }

  return result;
}

/**
 * Compares two byte arrays in byte order.
 *
 * @param {Array<number>} a One.
 * @param {Array<number>} b The other.
 * @returns {number} Negative, zero, or positive, as `a` sorts before, with,
 *   or after `b`.
 */
function compareBytes(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }

  return a.length - b.length;
}

/**
 * Makes the minimal two's-complement big-endian bytes of an integer, through
 * its hex digits.
 *
 * @param {bigint} n The integer.
 * @returns {Array<number>} The bytes.
 */
function referenceIntegerBytes(n) {
  const magnitude = (n < 0n) ? (-n - 1n) : n;
  const bitLength = (magnitude === 0n) ? 0 : magnitude.toString(2).length;
  const count     = Math.floor(bitLength / 8) + 1;
  const digits    = BigInt.asUintN(count * 8, n).toString(16)
    .padStart(count * 2, '0');

  return Array.from({ length: count },
    (_unused, i) => parseInt(digits.slice(i * 2, (i * 2) + 2), 16));
}

/**
 * @type {object} The tag bytes of the standard quant units, by unit, per the
 * manual's hashing page.
 */
const REFERENCE_QUANT_UNITS = Object.freeze({
  epochNsec:    0x27,
  epochDay:     0x28,
  durationNsec: 0x2e,
  durationDay:  0x2f
});

/**
 * @type {number} The tag byte of any other `quant`, per the manual's hashing
 * page.
 */
const REFERENCE_QUANT_TAG = 0x30;

/**
 * Builds the whole `fid1` byte stream of a value, the plain way, by the
 * manual's hashing page: the reference that `Fid1` is checked against.
 *
 * @param {BaseFabricValue} value The value.
 * @returns {Array<number>} The stream.
 */
function referenceStream(value) {
  const out = [];

  const leb = (n) => {
    let rest = n;
    do {
      const low = rest % 128;
      rest = Math.floor(rest / 128);
      out.push((rest === 0) ? low : (low | 0x80));
    } while (rest !== 0);
  };
  const raw = (data) => {
    for (const b of data) {
      out.push(b);
    }
  };
  const text = (t) => {
    const encoded = referenceWtf8(t);

    if (encoded.length <= 64) {
      out.push(0x24);
      leb(encoded.length);
      raw(encoded);
    } else {
      out.push(0xf0);
      raw(Sha256.digest(Uint8Array.from(encoded)));
    }
  };
  const integer = (tag, n) => {
    const encoded = referenceIntegerBytes(n);
    out.push(tag);
    leb(encoded.length);
    raw(encoded);
  };
  const byteValue = (b) => {
    out.push(0x25);
    leb(b.length);
    raw(b.value);
  };
  const walk = (v) => {
    switch (v.typeName) {
      case 'array': {
        out.push(0x10);
        for (let i = 0; i < v.length;) {
          if (v.getElseNull(i) === null) {
            let run = 0;
            while ((i < v.length) && (v.getElseNull(i) === null)) {
              run++;
              i++;
            }
            out.push(0x01);
            leb(run);
          } else {
            walk(v.getElseNull(i));
            i++;
          }
        }
        out.push(0x00);
        break;
      }

      case 'boolean': {
        out.push(0x22, v.value ? 1 : 0);
        break;
      }

      case 'blob': {
        byteValue(v);
        break;
      }

      case 'float': {
        const view = new DataView(new ArrayBuffer(8));
        view.setFloat64(0, Number.isNaN(v.value) ? NaN : v.value);
        out.push(0x23);
        raw(Number.isNaN(v.value)
          ? [0x7f, 0xf8, 0, 0, 0, 0, 0, 0]
          : new Uint8Array(view.buffer));
        break;
      }

      case 'hash': {
        out.push(0x29);
        text(v.tag.string);
        leb(v.blob.length);
        raw(v.blob.value);
        break;
      }

      case 'pickle': {
        out.push(0x12);
        text(v.tag.string);
        walk(v.payload);
        break;
      }

      case 'int': {
        integer(0x26, v.value);
        break;
      }

      case 'null': {
        out.push(0x20);
        break;
      }

      case 'quant': {
        const unit = v.unit.string;
        const byte = Object.hasOwn(REFERENCE_QUANT_UNITS, unit)
          ? REFERENCE_QUANT_UNITS[unit]
          : undefined;

        if ((byte !== undefined) && (v.value.typeName === 'int')) {
          integer(byte, v.value.value);
        } else {
          out.push(REFERENCE_QUANT_TAG);
          text(unit);
          walk(v.value);
        }
        break;
      }

      case 'record': {
        const keys = [...v.keys()]
          .sort((a, b) => compareBytes(referenceWtf8(a), referenceWtf8(b)));
        out.push(0x11);
        for (const key of keys) {
          text(key);
          walk(v.getElseNull(key));
        }
        out.push(0x00);
        break;
      }

      case 'string': {
        text(v.text);
        break;
      }

      case 'symbol': {
        out.push(0x2a);
        text(v.string);
        break;
      }

      case 'undefined': {
        out.push(0x21);
        break;
      }

      default: {
        throw new Error(`Unexpected type: ${v.typeName}`);
      }
    }
  };

  walk(value);
  return out;
}

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32` (CC0), with bryc's JavaScript arithmetic (public domain, or
 * MIT), as in the benchmark documents (see `src/tester/README.md`).
 *
 * @param {number} seed The seed.
 * @returns {() => number} A function returning floats in `[0, 1)`.
 */
function randomFrom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @type {number} The sink's buffer size, around which sizes cluster. */
const SIZE = ByteSink.BUFFER_SIZE;

/**
 * @type {Array<number>} Lengths at the internal boundaries: the direct
 * string form's limit, and the sink's buffer size and its multiples.
 */
const BOUNDARY_LENGTHS = [
  63, 64, 65, SIZE - 1, SIZE, SIZE + 1, (2 * SIZE) - 1, 2 * SIZE,
  (2 * SIZE) + 1, (3 * SIZE) + 5
];

/**
 * Makes the generators of random values.
 *
 * @param {() => number} random The generator of numbers.
 * @returns {{ value: (depth: number) => BaseFabricValue,
 *   text: (length: number) => string,
 *   blobValue: (length: number) => FabricBlob,
 *   integer: (byteLength: number) => bigint,
 *   length: () => number }} The generators.
 */
function generatorsOf(random) {
  const below  = (n) => Math.floor(random() * n);
  const pieces = [
    'a', 'k', '~', ' ', '\u0000', '\u007f', '\u0080', 'é', '\u07ff', '\u0800',
    '€', '\ue000', '\uffff', '\u{10000}', '\u{1f600}', '\u{10ffff}', '\ud800',
    '\udbff', '\udc00', '\udfff'
  ];

  const length = () => ((random() < 0.9)
    ? below(90)
    : BOUNDARY_LENGTHS[below(BOUNDARY_LENGTHS.length)]);
  const text = (n) => {
    // Mostly ASCII, so that text of every length occurs in the direct form.
    let result = '';
    while (result.length < n) {
      result += (random() < 0.7)
        ? String.fromCharCode(0x20 + below(0x5f))
        : pieces[below(pieces.length)];
    }
    return FlanText.fromUtf16(result.slice(0, n));
  };
  const blobValue = (n) =>
    new FabricBlob(Uint8Array.from({ length: n }, () => below(256)));
  const integer = (n) => {
    const digits = Array.from({ length: n },
      () => below(256).toString(16).padStart(2, '0')).join('');
    const magnitude = BigInt(`0x0${digits}`);
    return (random() < 0.5) ? -magnitude : magnitude;
  };
  const smallLength = () => ((random() < 0.95) ? below(20) : length());

  const value = (depth) => {
    const kinds = (depth > 0) ? 21 : 17;

    switch (below(kinds)) {
      case 0: {
        return FabricNull.INSTANCE;
      }

      case 1: {
        return FabricUndefined.INSTANCE;
      }

      case 2: {
        return FabricBoolean.from(random() < 0.5);
      }

      case 3: {
        const special = [0, -0, NaN, Infinity, -Infinity, 5e-324, 1.5];
        return float((random() < 0.3)
          ? special[below(special.length)]
          : (random() - 0.5) * (2 ** below(80)));
      }

      case 4: {
        return int(integer(smallLength()));
      }

      case 5:
      case 6: {
        return str(text(length()));
      }

      case 7: {
        return blobValue(length());
      }

      case 8: {
        return sym(text(below(70)));
      }

      case 9: {
        return new FabricHash(sym(text(below(10))), blobValue(1 + below(40)));
      }

      case 10: {
        const units = ['epochNsec', 'epochDay', 'durationNsec', 'durationDay'];
        return quant(units[below(units.length)], int(integer(below(12))));
      }

      case 11: {
        const units = ['epochDay', 'durationNsec', 'x', 'epochDay@1'];
        return quant(units[below(units.length)],
          float((random() - 0.5) * (2 ** below(80))));
      }

      case 12: {
        return quant(text(below(70)), (random() < 0.5)
          ? int(integer(below(12)))
          : float(random()));
      }

      case 13: {
        const tags = ['EpochNsec@1', 'EpochDay@1', 'DurationNsec@1', 'DurationDay@1'];
        return inst(tags[below(tags.length)], (random() < 0.5)
          ? int(integer(below(5)))
          : str(text(below(5))));
      }

      case 14: {
        return keyPairPickle(text(1 + below(10)), blobValue(below(40)),
          blobValue(below(70)));
      }

      case 15: {
        return (random() < 0.5)
          ? unavailablePickle('pending')
          : unavailablePickle('error', 'network',
            (random() < 0.5) ? null : text(below(80)));
      }

      case 16: {
        return str(text(below(66)));
      }

      case 17:
      case 18: {
        const builder = new FabricArray.Builder();
        const count   = below(12);
        for (let i = 0; i < count; i++) {
          if (random() < 0.25) {
            const runs = [1, 2, 127, 128, 129, 16_383, 16_384, 70_000];
            builder.addHoles((random() < 0.8)
              ? 1 + below(5)
              : runs[below(runs.length)]);
          } else {
            builder.addElement(value(depth - 1));
          }
        }
        return builder.build();
      }

      case 19: {
        const entries = [];
        const count   = below(10);
        for (let i = 0; i < count; i++) {
          entries.push([text(below(8)), value(depth - 1)]);
        }
        return new FabricRecord(entries);
      }

      default: {
        return new FabricPickle(sym(text(1 + below(12))), value(depth - 1));
      }
    }
  };

  return { value, text, blobValue, integer, length };
}

/**
 * Checks `Fid1` against the reference on a value: the stream, byte for byte,
 * and the digest, against one digest of the reference's whole stream.
 *
 * @param {BaseFabricValue} value The value.
 */
function expectAsReference(value) {
  const want       = Uint8Array.from(referenceStream(value));
  const wantDigest = hex(Sha256.digest(want));
  const got        = Fid1.streamOf(value);

  if (want.length <= 2000) {
    // Short enough that a difference is worth seeing byte by byte.
    expect(hex(got)).toBe(hex(want));
  }

  expect(hex(Sha256.digest(got))).toBe(wantDigest);
  expect(hex(Fid1.digestOf(value))).toBe(wantDigest);
}

describe('Fid1, against a reference built the plain way', () => {
  test('agrees on seeded random values', () => {
    const { value } = generatorsOf(randomFrom(0xf1d1));

    for (let i = 0; i < 400; i++) {
      expectAsReference(value(3));
    }
  });

  test('agrees on values of every type at the boundary lengths', () => {
    const { text, blobValue, integer } = generatorsOf(randomFrom(0xb0b));

    for (const length of [0, 1, ...BOUNDARY_LENGTHS]) {
      expectAsReference(str('x'.repeat(length)));
      expectAsReference(str(text(length)));
      expectAsReference(str('é'.repeat(Math.ceil(length / 2))));
      expectAsReference(str('\u{1f600}'.repeat(Math.ceil(length / 4))));
      expectAsReference(str('\ud800'.repeat(Math.ceil(length / 3))));
      expectAsReference(blobValue(length));
      expectAsReference(int(integer(length)));
      expectAsReference(new FabricHash(sym('t'), blobValue(length + 1)));
      expectAsReference(arr(hole(length + 1), int(1n)));
    }
  });

  test('agrees on every piece straddling the end of the sink\'s buffer', () => {
    const { blobValue, text, integer } = generatorsOf(randomFrom(0x5eed));
    const pieces = [
      float(-1.25), float(NaN), str(''), str('k'.repeat(64)),
      str('\u{1f600}'.repeat(16)), str('é'.repeat(40)), str('\ud800'),
      str(text(500)), int(integer(3)), int(integer(SIZE + 2)), blobValue(5),
      blobValue(SIZE + 3), arr(hole(300), int(-1n)),
      rec({ b: int(1n), a: str('x') }),
      new FabricPickle(sym('Map@1'), arr()),
      new FabricHash(sym('fid1'), blobValue(32))
    ];
    const lebLength = (n) => Math.max(1, Math.ceil(Math.log2(n + 1) / 7));

    const rooms = new Map([
      [SIZE, Array.from({ length: 71 }, (_unused, i) => i)],
      [2 * SIZE, [0, 1, 7, 8, 9, 31, 32, 33, 63, 64, 65, 66]]
    ]);

    for (const [target, targetRooms] of rooms) {
      for (const room of targetRooms) {
        // A leading `blob` whose stream ends `room` bytes short of the
        // target: the array's tag, the blob's tag, its length, and its
        // payload.
        let payload = target - room - 4;
        while ((2 + lebLength(payload) + payload) > (target - room)) {
          payload--;
        }
        while ((2 + lebLength(payload) + payload) < (target - room)) {
          payload++;
        }
        const filler = blobValue(payload);

        for (const piece of pieces) {
          expectAsReference(arr(filler, piece, float(2)));
        }
      }
    }
  });

  test('agrees on long strings, with surrogates where they are encoded in pieces', () => {
    // `Fid1` encodes a string longer than 64 Ki code units a piece of that
    // many at a time; each case puts a pair, half of one, or an unpaired
    // surrogate at or around the end of a piece.
    const chunk = 64 * 1024;
    const { text } = generatorsOf(randomFrom(0x10ff));
    const around = (at, inner) =>
      `${'a'.repeat(at)}${inner}${'b'.repeat((2 * chunk) - at)}`;

    const starts = [chunk - 2, chunk - 1, chunk, chunk + 1, (2 * chunk) - 1];

    for (const at of starts) {
      for (const inner of ['\u{1f600}', '\ud800', '\udc00', '\ud800\ud800\udc00',
        '\udc00\ud800', 'é€']) {
        expectAsReference(str(around(at, inner)));
      }
    }

    expectAsReference(str('\u{1f600}'.repeat(chunk)));
    expectAsReference(str(`x${'\u{1f600}'.repeat(chunk)}`));
    expectAsReference(str('\ud800'.repeat(chunk + 1)));
    expectAsReference(str(text((3 * chunk) + 7)));
    expectAsReference(str('z'.repeat(chunk)));
    expectAsReference(str('z'.repeat(chunk + 1)));
  });

  test('agrees on records whose keys need sorting', () => {
    const { text } = generatorsOf(randomFrom(0x50f7));

    for (let i = 0; i < 50; i++) {
      const entries = Array.from({ length: 1 + (i * 7) },
        (_unused, j) => [text(j % 9), int(BigInt(j))]);
      expectAsReference(new FabricRecord(entries));
    }

    expectAsReference(rec({ '\u{10000}': int(1n), '\ue000': int(2n), '\ud800': int(3n),
      '\udc00': int(4n), '': int(5n), 'é': int(6n) }));
  });

  test('hashes a value of any depth: 100,000 levels of each container', () => {
    const DEPTH = 100_000;
    const leaf  = int(7n);
    const kinds = {
      array:    { wrap: (v) => arr(v), open: [0x10], close: [0x00] },
      record:   {
        wrap:  (v) => new FabricRecord([['k', v]]),
        open:  [0x11, 0x24, 0x01, 0x6b],
        close: [0x00]
      },
      pickle: {
        wrap:  (v) => new FabricPickle(sym('T@1'), v),
        open:  [0x12, 0x24, 0x03, 0x54, 0x40, 0x31],
        close: []
      }
    };
    const kindNames = Object.keys(kinds);

    for (const pattern of [...kindNames.map((k) => [k]), kindNames]) {
      // Built from the inside out; level `i` (from the outside) is of kind
      // `pattern[i % pattern.length]`.
      let value = leaf;
      for (let i = DEPTH - 1; i >= 0; i--) {
        value = kinds[pattern[i % pattern.length]].wrap(value);
      }

      const want = [];
      for (let i = 0; i < DEPTH; i++) {
        want.push(...kinds[pattern[i % pattern.length]].open);
      }
      want.push(0x26, 0x01, 0x07);
      for (let i = DEPTH - 1; i >= 0; i--) {
        want.push(...kinds[pattern[i % pattern.length]].close);
      }
      const wantDigest = hex(Sha256.digest(Uint8Array.from(want)));

      expect(hex(Sha256.digest(Fid1.streamOf(value)))).toBe(wantDigest);
      expect(hex(Fid1.digestOf(value))).toBe(wantDigest);
      expect(hex(value.hash('fid1').blob.value)).toBe(wantDigest);
    }
  });

  test('agrees on deep-ish nesting', () => {
    /** @type {BaseFabricValue} */
    let value = str('leaf');
    for (let i = 0; i < 100; i++) {
      if ((i % 3) === 0) {
        value = arr(value, hole(i + 1));
      } else if ((i % 3) === 1) {
        value = rec({ [`k${i}`]: value });
      } else {
        value = new FabricPickle(sym(`T${i}@1`), value);
      }
    }

    expectAsReference(value);
  });

  test.each`
    name                                | make                                         | className
    ${'an `iota`'}                      | ${() => new FabricIota(0n)}                  | ${'Iota'}
    ${'a function'}                     | ${() => new FabricFunction(new FabricIota(-1n, 'f'), 0, () => int(0n))} | ${'Function'}
    ${'an array holding an `iota`'}     | ${() => arr(int(1n), new FabricIota(0n))}    | ${'Iota'}
    ${'a record holding one, deep'}     | ${() => rec({ a: arr(rec({ b: new FabricIota(3n) })) })} | ${'Iota'}
    ${'a pickle whose payload is one'}    | ${() => new FabricPickle(sym('T@1'), new FabricIota(0n))}   | ${'Iota'}
  `('hashing $name is a runtime error', ({ make, className }) => {
    const message = `Cannot hash a value of class \`${className}\` with \`fid1\`.`;

    expect(() => Fid1.hash(make())).toThrow(FlanRuntimeError);
    expect(() => Fid1.hash(make())).toThrow(message);
    expect(() => Fid1.streamOf(make())).toThrow(message);
  });
});
