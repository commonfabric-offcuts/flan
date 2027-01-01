import { FlanArgError } from '@this/error';
import { TwosComplement } from '@this/util';

const bytes = (...values) => new Uint8Array(values);

/**
 * Converts a `bigint` to its minimal two's-complement big-endian bytes one
 * byte at a time, the plain way (quadratic in the size), as the reference
 * that the library's conversion is checked against.
 *
 * @param {bigint} n The integer.
 * @returns {Array<number>} The bytes.
 */
function referenceBytes(n) {
  const magnitude = (n < 0n) ? (-n - 1n) : n;
  const bitLength = (magnitude === 0n) ? 0 : magnitude.toString(2).length;
  const count     = Math.floor(bitLength / 8) + 1;
  const result    = [];
  let   value     = BigInt.asUintN(count * 8, n);

  for (let i = 0; i < count; i++) {
    result.unshift(Number(value & 0xffn));
    value >>= 8n;
  }

  return result;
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

/**
 * Makes a random `bigint` of exactly the given bit length (its top bit set),
 * with a random sign.
 *
 * @param {() => number} random The generator.
 * @param {number} bits The bit length, at least one.
 * @returns {bigint} The integer.
 */
function randomBigint(random, bits) {
  const words = [];

  for (let i = 0; i < Math.ceil(bits / 32); i++) {
    words.push(Math.floor(random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, '0'));
  }

  const value = BigInt.asUintN(bits, BigInt(`0x${words.join('')}`))
    | (1n << BigInt(bits - 1));

  return (random() < 0.5) ? -value : value;
}

describe('TwosComplement', () => {
  test.each`
    n                       | expected
    ${0n}                   | ${[0x00]}
    ${1n}                   | ${[0x01]}
    ${127n}                 | ${[0x7f]}
    ${128n}                 | ${[0x00, 0x80]}
    ${255n}                 | ${[0x00, 0xff]}
    ${256n}                 | ${[0x01, 0x00]}
    ${32767n}               | ${[0x7f, 0xff]}
    ${32768n}               | ${[0x00, 0x80, 0x00]}
    ${-1n}                  | ${[0xff]}
    ${-2n}                  | ${[0xfe]}
    ${-128n}                | ${[0x80]}
    ${-129n}                | ${[0xff, 0x7f]}
    ${-256n}                | ${[0xff, 0x00]}
    ${-32768n}              | ${[0x80, 0x00]}
    ${-32769n}              | ${[0xff, 0x7f, 0xff]}
    ${(1n << 64n)}          | ${[0x01, 0, 0, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 64n)}         | ${[0xff, 0, 0, 0, 0, 0, 0, 0, 0]}
    ${(1n << 48n) - 1n}     | ${[0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]}
    ${(1n << 48n)}          | ${[0x01, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 48n)}         | ${[0xff, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 48n) - 1n}    | ${[0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]}
    ${(1n << 63n) - 1n}     | ${[0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]}
    ${(1n << 63n)}          | ${[0x00, 0x80, 0, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 63n)}         | ${[0x80, 0, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 63n) - 1n}    | ${[0xff, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]}
    ${(1n << 64n) - 1n}     | ${[0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]}
  `('converts $n both ways', ({ n, expected }) => {
    const got = TwosComplement.fromBigint(n);

    expect([...got]).toStrictEqual(expected);
    expect(TwosComplement.isMinimal(got)).toBe(true);
    expect(TwosComplement.toBigint(got)).toBe(n);
  });

  test('converts powers of two, and their neighbors, as the reference does', () => {
    // The sizes through 37 bytes, past each change of method (at 4, 8, and
    // 32 bytes), and some around 128 bytes.
    const exponents = [
      ...Array.from({ length: 300 }, (_unused, k) => BigInt(k)),
      ...Array.from({ length: 41 }, (_unused, k) => BigInt(k + 1004))
    ];

    for (const k of exponents) {
      const power = 1n << k;

      for (const n of [power - 1n, power, power + 1n, -power, -power - 1n]) {
        const got = TwosComplement.fromBigint(n);

        expect([...got]).toStrictEqual(referenceBytes(n));
        expect(TwosComplement.toBigint(got)).toBe(n);
      }
    }
  });

  test('round-trips random integers of many sizes, up to 2^20 bits', () => {
    const random  = randomFrom(0x7c0ffee);
    const maxLog2 = 20;

    for (let i = 0; i < 120; i++) {
      // Sizes spread evenly by magnitude of size, so small ones are as
      // well covered as big ones; then the sizes at and around byte
      // boundaries, and the largest.
      const bits = Math.max(1, Math.round(2 ** (random() * maxLog2)));

      for (const size of [bits, bits - (bits % 8), (bits | 7) + 1]) {
        if (size < 1) {
          continue;
        }

        const n   = randomBigint(random, size);
        const got = TwosComplement.fromBigint(n);
        const mag = (n < 0n) ? (-n - 1n) : n;
        const len = (mag === 0n) ? 0 : mag.toString(2).length;

        expect(got.length).toBe(Math.floor(len / 8) + 1);
        expect(TwosComplement.isMinimal(got)).toBe(true);
        expect(TwosComplement.toBigint(got)).toBe(n);

        if (size <= 4096) {
          expect([...got]).toStrictEqual(referenceBytes(n));
        }
      }
    }

    const largest = randomBigint(random, 2 ** maxLog2);

    expect(TwosComplement.toBigint(TwosComplement.fromBigint(largest)))
      .toBe(largest);
    expect(TwosComplement.toBigint(TwosComplement.fromBigint(-largest)))
      .toBe(-largest);
  });

  test('reads non-minimal bytes as the same value', () => {
    expect(TwosComplement.toBigint(bytes(0x00, 0x00, 0x05))).toBe(5n);
    expect(TwosComplement.toBigint(bytes(0xff, 0xff, 0xfb))).toBe(-5n);
    expect(TwosComplement.toBigint(new Uint8Array(9).fill(0x00, 0, 8)))
      .toBe(0n);
    expect(TwosComplement.toBigint(new Uint8Array(9).fill(0xff))).toBe(-1n);
    expect(TwosComplement.toBigint(bytes(0, 0, 0, 0, 0, 0, 0, 0, 0x05)))
      .toBe(5n);
    expect(TwosComplement.toBigint(
      bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfb)))
      .toBe(-5n);

    for (const length of [33, 200]) {
      const zeros = new Uint8Array(length);
      const ones  = new Uint8Array(length).fill(0xff);

      zeros[length - 1] = 0x05;
      ones[length - 1]  = 0xfb;

      expect(TwosComplement.toBigint(zeros)).toBe(5n);
      expect(TwosComplement.toBigint(ones)).toBe(-5n);
    }
  });

  test.each`
    input                 | minimal
    ${[]}                 | ${false}
    ${[0x00]}             | ${true}
    ${[0xff]}             | ${true}
    ${[0x00, 0x00]}       | ${false}
    ${[0x00, 0x7f]}       | ${false}
    ${[0x00, 0x80]}       | ${true}
    ${[0xff, 0xff]}       | ${false}
    ${[0xff, 0x80]}       | ${false}
    ${[0xff, 0x7f]}       | ${true}
    ${[0x01, 0x00]}       | ${true}
  `('judges $input minimal: $minimal', ({ input, minimal }) => {
    expect(TwosComplement.isMinimal(bytes(...input))).toBe(minimal);
  });

  test('throws an argument error for bad arguments', () => {
    // @ts-expect-error: a number for a bigint, on purpose
    expect(() => TwosComplement.fromBigint(5)).toThrow(FlanArgError);
    // @ts-expect-error: an array of numbers for a `Uint8Array`, on purpose
    expect(() => TwosComplement.toBigint([5])).toThrow(FlanArgError);
    expect(() => TwosComplement.toBigint(bytes()))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a `Uint8Array`, on purpose
    expect(() => TwosComplement.isMinimal('x')).toThrow(FlanArgError);
  });
});
