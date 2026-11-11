import {
  BaseFabricValue, FabricArray, FabricBytes, FabricDurationDay,
  FabricDurationNsec, FabricEpochDay, FabricEpochNsec, FabricFloat,
  FabricGlobals, FabricHash, FabricInstance, FabricInteger, FabricKeyPair,
  FabricNull, FabricRecord, FabricRegExp, FabricString, FabricSymbol,
  FabricUnavailable, FabricUndefined
} from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { Utf8 } from '@this/util';

const hex    = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const stream = (value) => hex(Fid1.streamOf(value)).replace(/(..)/g, '$1 ').trim();
const bytes  = (...b) => new FabricBytes(new Uint8Array(b));
const str    = (s) => new FabricString(s);
const sym    = (s) => new FabricSymbol(s);
const int    = (n) => new FabricInteger(n);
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
    ${'7.2'}  | ${BaseFabricValue.classForTypeName('boolean').from(true)}        | ${'22 01'}
    ${'7.3'}  | ${BaseFabricValue.classForTypeName('boolean').from(false)}       | ${'22 00'}
    ${'7.4'}  | ${float(42)}                                                     | ${'23 40 45 00 00 00 00 00 00'}
    ${'7.5'}  | ${float(0)}                                                      | ${'23 00 00 00 00 00 00 00 00'}
    ${'7.5'}  | ${float(-0)}                                                     | ${'23 80 00 00 00 00 00 00 00'}
    ${'7.6'}  | ${str('hello')}                                                  | ${'24 05 68 65 6c 6c 6f'}
    ${'7.7'}  | ${str('')}                                                       | ${'24 00'}
    ${'7.8'}  | ${FabricUndefined.INSTANCE}                                      | ${'21'}
    ${'7.9'}  | ${new FabricEpochNsec(0n)}                                       | ${'27 01 00'}
    ${'7.10'} | ${new FabricEpochDay(42n)}                                       | ${'28 01 2a'}
    ${'7.11'} | ${new FabricHash(sym('fid1'), bytes(0xde, 0xad, 0xbe, 0xef))}    | ${'29 24 04 66 69 64 31 04 de ad be ef'}
    ${'7.12'} | ${new FabricRegExp('abc', 'gi', 'es2025')}                       | ${'2b 24 03 61 62 63 24 02 67 69 24 06 65 73 32 30 32 35'}
    ${'7.13'} | ${new FabricKeyPair('Ed25519', bytes(0xde, 0xad), bytes(0xbe, 0xef, 0x01))} | ${'2c 24 07 45 64 32 35 35 31 39 25 02 de ad 25 03 be ef 01'}
    ${'7.14'} | ${arr(float(1), hole(), float(3))}                                | ${'10 23 3f f0 00 00 00 00 00 00 01 01 23 40 08 00 00 00 00 00 00 00'}
    ${'7.15'} | ${arr()}                                                         | ${'10 00'}
    ${'7.16'} | ${rec({ a: float(1), b: float(2) })}                             | ${'11 24 01 61 23 3f f0 00 00 00 00 00 00 24 01 62 23 40 00 00 00 00 00 00 00 00'}
    ${'7.17'} | ${rec({})}                                                       | ${'11 00'}
    ${'7.18'} | ${arr(float(1), FabricUndefined.INSTANCE, float(3))}             | ${'10 23 3f f0 00 00 00 00 00 00 21 23 40 08 00 00 00 00 00 00 00'}
    ${'7.18'} | ${arr(float(1), FabricNull.INSTANCE, float(3))}                  | ${'10 23 3f f0 00 00 00 00 00 00 20 23 40 08 00 00 00 00 00 00 00'}
    ${'7.20'} | ${new FabricUnavailable('error', 'network', 'boom')}             | ${'2d 24 05 65 72 72 6f 72 24 07 6e 65 74 77 6f 72 6b 24 04 62 6f 6f 6d'}
    ${'7.20'} | ${new FabricUnavailable('pending')}                              | ${'2d 24 07 70 65 6e 64 69 6e 67 20 20'}
    ${'7.22'} | ${new FabricDurationNsec(42n)}                                   | ${'2e 01 2a'}
    ${'7.23'} | ${new FabricDurationDay(7n)}                                     | ${'2f 01 07'}
  `('produces the stream of example $section', ({ value, expected }) => {
    expect(stream(value)).toBe(expected);
  });

  test.each`
    label                    | value                                                     | expected
    ${'integer 0'}           | ${int(0n)}                                                | ${'26 01 00'}
    ${'integer 127'}         | ${int(127n)}                                              | ${'26 01 7f'}
    ${'integer 128'}         | ${int(128n)}                                              | ${'26 02 00 80'}
    ${'integer -1'}          | ${int(-1n)}                                               | ${'26 01 ff'}
    ${'integer -129'}        | ${int(-129n)}                                             | ${'26 02 ff 7f'}
    ${'float NaN'}           | ${float(NaN)}                                             | ${'23 7f f8 00 00 00 00 00 00'}
    ${'float +Infinity'}     | ${float(Infinity)}                                        | ${'23 7f f0 00 00 00 00 00 00'}
    ${'float -Infinity'}     | ${float(-Infinity)}                                       | ${'23 ff f0 00 00 00 00 00 00'}
    ${'bytes empty'}         | ${bytes()}                                                | ${'25 00'}
    ${'bytes'}               | ${bytes(1, 2, 3)}                                         | ${'25 03 01 02 03'}
    ${'symbol'}              | ${new FabricSymbol('foo')}                                | ${'2a 24 03 66 6f 6f'}
    ${'instance'}            | ${new FabricInstance(sym('Map@1'), arr())}                | ${'12 24 05 4d 61 70 40 31 10 00'}
    ${'unavailable no msg'}  | ${new FabricUnavailable('error', 'general')}              | ${'2d 24 05 65 72 72 6f 72 24 07 67 65 6e 65 72 61 6c 20'}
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
    expect(hex(Fid1.streamOf(new FabricInstance(sym(long), int(1n))))).toBe(`12f0${want}260101`);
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
    expect(hex(hash.bytes.value))
      .toBe(hex(Sha256.digest(Fid1.streamOf(value))));
    expect(hex(Fid1.digestOf(value))).toBe(hex(hash.bytes.value));
    expect(hash.equals(value.hashUsing('fid1'))).toBe(true);
    expect(hash.equals(value._model_hashUsing(sym('fid1')))).toBe(true);
  });

  test('rejects a non-value', () => {
    expect(() => Fid1.streamOf('hello')).toThrow(FabrivalArgumentError);
    expect(() => Fid1.hash(null)).toThrow(FabrivalArgumentError);
  });

  test('hashes a `globals` as the instance it is', () => {
    const globals = FabricGlobals.from({ env: { A: 'x' }, argv: ['fvi'], args: [int(1n)] });
    const twin    = new FabricInstance(sym('core.Globals'), rec({
      args: arr(int(1n)), argv: arr(str('fvi')), env: rec({ A: str('x') })
    }));

    expect(globals.hashUsing('fid1').equals(twin.hashUsing('fid1'))).toBe(true);
    expect(arr(globals).hashUsing('fid1').equals(arr(twin).hashUsing('fid1'))).toBe(true);
    expect(hex(Fid1.digestOf(globals))).toBe(hex(Fid1.digestOf(twin)));
  });

  test('`hashUsing()` checks the algorithm name', () => {
    expect(() => str('x').hashUsing('md5')).toThrow(FabrivalRuntimeError);
    expect(() => str('x').hashUsing('md5')).toThrow('Unknown hash algorithm: `md5`.');
    expect(() => str('x').hashUsing(1)).toThrow(FabrivalArgumentError);
  });
});
