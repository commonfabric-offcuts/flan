import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricArray, FabricFunction, FabricInt, FabricIota, FabricPickle,
  FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Fid1, Fid1Stream } from '@this/hash-fid1';
import { FlanHash } from '@this/hash-flan';
import { Sha256 } from '@this/sha256';
import { FlanText } from '@this/text-syntax';
import { Utf8 } from '@this/util';

const hex    = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const spaced = (b) => hex(b).replace(/(..)/g, '$1 ').trim();
const stream = (value) => spaced(FlanHash.streamOf(value));
const iota   = (n) => new FabricIota(n);
const func   = (n) =>
  new FabricFunction(iota(n), 0, () => new FabricInt(0n));

/** The prefix, ASCII `flan:`, as the stream shows it. */
const PREFIX = '66 6c 61 6e 3a';

beforeAll(async () => {
  await Sha256.init();
});

describe('FlanHash', () => {
  test('is named `flan`, and tags its hashes so', () => {
    const hash = FlanHash.hash(new FabricInt(1n));

    expect(FlanHash.NAME).toBe('flan');
    expect(hash.typeName).toBe('hash');
    expect(hash.tag.equals(new FabricSymbol('flan'))).toBe(true);
    expect(hash.blob.length).toBe(32);
  });

  test.each([
    ['1'], ['"hello"'], ['[1, hole * 3, { a: null }]'], ['#T@1(1.5)'],
    ['#quant[epochDay: 42]'], ['#base64[fid1: AAEC]'], ['[]'],
    [`"${'x'.repeat(100)}"`]
  ])('the stream of the data %s is `flan:` and then its `fid1` stream', (text) => {
    const value = Fval1Parser.parseOne(text);

    expect(hex(FlanHash.streamOf(value)))
      .toBe(`${PREFIX.replaceAll(' ', '')}${hex(Fid1.streamOf(value))}`);
    expect(hex(FlanHash.digestOf(value)))
      .toBe(hex(Sha256.digest(FlanHash.streamOf(value))));
    expect(hex(FlanHash.digestOf(value))).not.toBe(hex(Fid1.digestOf(value)));
    expect(hex(FlanHash.hash(value).blob.value))
      .toBe(hex(FlanHash.digestOf(value)));
  });

  test('a string longer than 64 bytes is fed as its own SHA-256, as in `fid1`', () => {
    const text = 'x'.repeat(100);

    expect(stream(new FabricString(text))).toBe(
      `${PREFIX} f0 ${spaced(Sha256.digest(Utf8.encode(text)))}`);
  });

  test('a split surrogate pair is the three bytes of each half', () => {
    const pair  = FlanText.join('\ud83d', '\ude00');
    const bytes = 'ed a0 bd ed b8 80';

    expect(stream(new FabricString(pair))).toBe(`${PREFIX} 24 06 ${bytes}`);
    expect(stream(new FabricString('\u{1f600}')))
      .toBe(`${PREFIX} 24 04 f0 9f 98 80`);
    expect(stream(new FabricRecord([[pair, new FabricInt(1n)]])))
      .toBe(`${PREFIX} 11 24 06 ${bytes} 26 01 01 00`);

    // Around 64 bytes, and 64 Ki code units, where the form of a string's
    // encoding, and how it is made, change.
    for (const count of [57, 58, 59, 65_535, 65_536, 200_000]) {
      const whole = Uint8Array.from([
        ...Utf8.encode('x'.repeat(count)), 0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80
      ]);

      expect(stream(new FabricString(`${'x'.repeat(count)}${pair}`))).toBe(
        (count <= 58)
          ? `${PREFIX} 24 ${hex([count + 6])} ${spaced(whole)}`
          : `${PREFIX} f0 ${spaced(Sha256.digest(whole))}`);
    }
  });

  test.each`
    sequence      | bytes
    ${0n}         | ${'80 01 00'}
    ${1n}         | ${'80 01 01'}
    ${127n}       | ${'80 01 7f'}
    ${128n}       | ${'80 02 00 80'}
    ${-1n}        | ${'80 01 ff'}
    ${-129n}      | ${'80 02 ff 7f'}
    ${2n ** 64n}  | ${'80 09 01 00 00 00 00 00 00 00 00'}
  `('feeds the `iota` numbered $sequence as $bytes', ({ sequence, bytes }) => {
    expect(stream(iota(sequence))).toBe(`${PREFIX} ${bytes}`);
  });

  test('feeds a function as `81` and then its `iota`', () => {
    expect(stream(func(-1n))).toBe(`${PREFIX} 81 80 01 ff`);
    expect(stream(func(5n))).toBe(`${PREFIX} 81 80 01 05`);
  });

  test('feeds identity-bearing objects inside a value in their places', () => {
    const value = new FabricArray([
      new FabricInt(1n), iota(0n),
      new FabricRecord([['a', func(-1n)]]),
      new FabricPickle(new FabricSymbol('T@1'), iota(2n))
    ]);

    expect(stream(value)).toBe([
      PREFIX, '10', '26 01 01', '80 01 00',
      '11 24 01 61 81 80 01 ff 00',
      '12 24 03 54 40 31 80 01 02', '00'
    ].join(' '));
  });

  test('tells a function from its `iota`, an `iota` from an `int`, and one number from another', () => {
    const digests = [
      iota(0n), iota(1n), iota(-1n), func(-1n), func(0n), new FabricInt(0n),
      new FabricArray([iota(0n)])
    ].map((value) => hex(FlanHash.digestOf(value)));

    expect(new Set(digests).size).toBe(digests.length);
  });

  test('gives the same hash for the same number, whatever made the object', () => {
    expect(hex(FlanHash.digestOf(iota(3n))))
      .toBe(hex(FlanHash.digestOf(iota(3n))));
    expect(FlanHash.hash(func(-1n)).equals(FlanHash.hash(func(-1n))))
      .toBe(true);
  });

  test('hashes a value deep enough to exhaust a recursive walk', () => {
    let value = /** @type {*} */ (iota(0n));

    for (let i = 0; i < 100_000; i++) {
      value = new FabricArray([value]);
    }

    expect(FlanHash.digestOf(value).length).toBe(32);
  });

  test('throws an argument error for something other than a value', () => {
    expect(() => FlanHash.hash(/** @type {*} */ (1)))
      .toThrow(FlanArgError);
    expect(() => FlanHash.streamOf(/** @type {*} */ (null)))
      .toThrow(FlanArgError);
  });
});

describe('Fid1Stream', () => {
  test('with no prefix and without identity, is the `fid1` stream and digest', () => {
    const value = Fval1Parser.parseOne('[1, { a: "x" }]');
    const none  = new Uint8Array(0);

    expect(hex(Fid1Stream.streamOf(value, none, false)))
      .toBe(hex(Fid1.streamOf(value)));
    expect(hex(Fid1Stream.digestOf(value, none, false)))
      .toBe(hex(Fid1.digestOf(value)));
  });

  test('feeds the prefix first, whatever its length', () => {
    const value  = new FabricInt(1n);
    const prefix = new Uint8Array(10_000).fill(7);
    const bytes  = Fid1Stream.streamOf(value, prefix, false);

    expect(bytes.length).toBe(10_003);
    expect(hex(bytes.subarray(0, 10_000))).toBe(hex(prefix));
    expect(hex(bytes.subarray(10_000))).toBe('260101');
    expect(hex(Fid1Stream.digestOf(value, prefix, false)))
      .toBe(hex(Sha256.digest(bytes)));
  });

  test('without identity, an identity-bearing object is the `fid1` runtime error', () => {
    expect(() => Fid1Stream.digestOf(iota(0n), new Uint8Array(0), false))
      .toThrow('Cannot hash a value of class `Iota` with `fid1`.');
  });

  test('checks its arguments', () => {
    const value = new FabricInt(1n);

    expect(() => Fid1Stream.digestOf(value, /** @type {*} */ ('flan:'), true))
      .toThrow(FlanArgError);
    expect(() => Fid1Stream.streamOf(
      value, new Uint8Array(0), /** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });
});
