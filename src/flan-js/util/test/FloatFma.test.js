import { NATIVE_FMA_RESULTS } from './nativeFmaResults.js';

import { FloatFma } from '#p/FloatFma';

/**
 * Reads the encoding of a `number`.
 *
 * @param {number} x The number.
 * @returns {bigint} Its 64 bits.
 */
function bitsOf(x) {
  const view = new DataView(new ArrayBuffer(8));

  view.setFloat64(0, x);
  return view.getBigUint64(0);
}

/**
 * Makes a `number` from its encoding.
 *
 * @param {bigint} bits Its 64 bits.
 * @returns {number} The number.
 */
function fromBits(bits) {
  const view = new DataView(new ArrayBuffer(8));

  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

/**
 * Gives the `number` next above a positive finite one.
 *
 * @param {number} x The number.
 * @returns {number} The next one.
 */
function nextUp(x) {
  return fromBits(bitsOf(x) + 1n);
}

/**
 * Splits a finite `number` into an integer and a power of two.
 *
 * @param {number} x The number.
 * @returns {[bigint, number]} `m` and `e`, with `x = m * 2 ** e`.
 */
function decompose(x) {
  const bits     = bitsOf(Math.abs(x));
  const exponent = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);
  const m        = (exponent === 0) ? fraction : (fraction | (1n << 52n));

  return [(x < 0) ? -m : m, (exponent === 0) ? -1074 : (exponent - 1075)];
}

/**
 * Computes `a * b + c` exactly and rounds it once, to nearest, ties to even:
 * the reference that the emulation is checked against, for finite inputs
 * whose product and sum are not zero.
 *
 * @param {number} a The first factor.
 * @param {number} b The second factor.
 * @param {number} c The addend.
 * @returns {number} The result.
 */
function referenceFma(a, b, c) {
  const [ma, ea] = decompose(a);
  const [mb, eb] = decompose(b);
  const [mc, ec] = decompose(c);
  const e        = Math.min(ea + eb, ec);
  const sum      = ((ma * mb) << BigInt(ea + eb - e)) + (mc << BigInt(ec - e));

  if (sum === 0n) {
    return 0;
  }

  const magnitude = (sum < 0n) ? -sum : sum;
  const top       = magnitude.toString(2).length - 1 + e;
  const q         = Math.max(top - 52, -1074);
  let   kept      = magnitude;
  let   result;

  if (top > 1023) {
    result = Infinity;
  } else if (q > e) {
    const shift = BigInt(q - e);
    const rest  = magnitude - ((magnitude >> shift) << shift);
    const half  = 1n << (shift - 1n);

    kept = magnitude >> shift;

    if ((rest > half) || ((rest === half) && ((kept & 1n) === 1n))) {
      kept++;
    }

    // Overflows to `Infinity` where the rounding carries past the greatest
    // finite `number`.
    result = Number(kept) * pow2(q);
  } else {
    result = Number(kept) * pow2(e);
  }

  return (sum < 0n) ? -result : result;
}

/**
 * Makes a power of two, exactly, from the bits of its encoding.
 *
 * @param {number} k The exponent, from -1074 to 1023.
 * @returns {number} `2 ** k`.
 */
function pow2(k) {
  return fromBits((k >= -1022)
    ? (BigInt(k + 1023) << 52n)
    : (1n << BigInt(k + 1074)));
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
 * Makes a random `number`, with a significand of 53 random bits, a binary
 * exponent from `low` to `high`, and either sign.
 *
 * @param {() => number} random The generator.
 * @param {number} low The least exponent.
 * @param {number} high The greatest exponent.
 * @returns {number} The number.
 */
function randomNumber(random, low, high) {
  const exponent = low + Math.floor(random() * (high - low + 1));
  const value    = (1 + random()) * pow2(exponent);

  return (random() < 0.5) ? -value : value;
}

describe('FloatFma.fma()', () => {
  test('rounds once, as the exact reference does, over many magnitudes', () => {
    const random = randomFrom(0xf3a_0001);

    for (let i = 0; i < 20000; i++) {
      const a = randomNumber(random, -30, 30);
      const b = randomNumber(random, -60, 10);
      let   c = randomNumber(random, -90, 30);

      if ((i % 4) === 0) {
        // The sum cancels most of the product.
        c = -(a * b) * (1 + randomNumber(random, -60, -1));
      }

      expect([a, b, c, FloatFma.fma(a, b, c)])
        .toStrictEqual([a, b, c, referenceFma(a, b, c)]);
    }
  });

  test('rounds a sum which is exactly halfway, or just off it, as the reference does', () => {
    // `c` is made so that `a * b + c` is the error of the product plus or
    // minus half the spacing of the `number`s at `a * b`: a sum which is
    // halfway between two `number`s but for the product's error, whose sign
    // decides it; and then one unit off that.
    const random = randomFrom(0x7_1e5);
    let   count  = 0;

    while (count < 20000) {
      const a  = randomNumber(random, -20, 20);
      const b  = randomNumber(random, -20, 20);
      const p  = a * b;
      const ul = FloatFma.mulLow(a, b, p);

      if (ul === 0) {
        continue;
      }

      const half = (nextUp(Math.abs(p)) - Math.abs(p)) / 2;
      let   c    = (Math.sign(ul) * half) - ul;

      if ((count % 4) === 0) {
        c = Math.sign(c) * nextUp(Math.abs(c));
      }

      expect([a, b, c, FloatFma.fma(a, b, c)])
        .toStrictEqual([a, b, c, referenceFma(a, b, c)]);
      count++;
    }
  });

  test('rounds as the reference does over the whole range, subnormals included', () => {
    const random = randomFrom(0x31de);

    for (let i = 0; i < 5000; i++) {
      const a = randomNumber(random, -1074, 1023);
      const b = randomNumber(random, -1074, 1023);
      let   c = randomNumber(random, -1074, 1023);

      if ((i % 3) === 0) {
        c = -(a * b) * (1 + randomNumber(random, -60, -1));
      }

      if (!Number.isFinite(a * b) || !Number.isFinite(c) || (c === 0)
          || ((a * b) === 0)) {
        continue;
      }

      expect([a, b, c, FloatFma.fma(a, b, c)])
        .toStrictEqual([a, b, c, referenceFma(a, b, c)]);
    }
  });

  test.each`
    a                         | b                         | c                          | expected
    ${0}                      | ${5}                      | ${-0}                      | ${0}
    ${-0}                     | ${5}                      | ${-0}                      | ${-0}
    ${2}                      | ${3}                      | ${-6}                      | ${0}
    ${1e-200}                 | ${-1e-200}                | ${0}                       | ${-0}
    ${1e-200}                 | ${1e-200}                 | ${-0}                      | ${0}
    ${Infinity}               | ${0}                      | ${1}                       | ${NaN}
    ${Infinity}               | ${-2}                     | ${1}                       | ${-Infinity}
    ${1e300}                  | ${1e300}                  | ${-Infinity}               | ${-Infinity}
    ${NaN}                    | ${1}                      | ${1}                       | ${NaN}
    ${1.7976931348623157e308} | ${2}                      | ${-1.7976931348623157e308} | ${1.7976931348623157e308}
    ${1.7976931348623157e308} | ${1.0000000000000002}     | ${0}                       | ${Infinity}
    ${pow2(-600)}             | ${pow2(-500)}             | ${pow2(-1074)}             | ${pow2(-1074)}
    ${pow2(-538)}             | ${pow2(-538)}             | ${0}                       | ${0}
    ${pow2(-537)}             | ${pow2(-538)}             | ${0}                       | ${0}
    ${pow2(-537)}             | ${pow2(-537)}             | ${0}                       | ${5e-324}
    ${nextUp(pow2(-537))}     | ${pow2(-538)}             | ${0}                       | ${5e-324}
    ${1 + pow2(-27)}          | ${1 - pow2(-27)}          | ${-pow2(-150)}             | ${1 - pow2(-53)}
    ${1 + pow2(-27)}          | ${1 - pow2(-27)}          | ${pow2(-150)}              | ${1}
  `('gives $expected for $a * $b + $c', ({ a, b, c, expected }) => {
    expect(FloatFma.fma(a, b, c)).toBe(expected);
  });
});

describe('FloatFma, against a native fused multiply-add', () => {
  // Each line: `a`, `b`, `c`, `fma(a, b, c)`, and `fma(a, b, -(a * b))`, as
  // the bits of their encodings (see `nativeFmaResults.js`). Any `nan`
  // matches any `nan`.
  const records = NATIVE_FMA_RESULTS.trim().split('\n')
    .map((line) => line.split(' ').map((hex) => fromBits(BigInt(`0x${hex}`))));
  const same    = (x, y) => Object.is(x, y)
    || (Number.isNaN(x) && Number.isNaN(y));

  test('has its records', () => {
    expect(records.length).toBe(1640);
  });

  test('gives `fma()` exactly as the native one does', () => {
    for (const [a, b, c, expected] of records) {
      const got = FloatFma.fma(a, b, c);

      if (!same(got, expected)) {
        expect([a, b, c, got]).toStrictEqual([a, b, c, expected]);
      }
    }
  });

  test('gives `mulLow()` exactly as the native `fma()` does', () => {
    for (const [a, b, , , expected] of records) {
      const got = FloatFma.mulLow(a, b, a * b);

      if (!same(got, expected)) {
        expect([a, b, got]).toStrictEqual([a, b, expected]);
      }
    }
  });
});

describe('FloatFma.mulLow()', () => {
  test('gives the exact error of a product, and else its rounding', () => {
    const random = randomFrom(0x101a);

    for (let i = 0; i < 20000; i++) {
      // Every other one over the whole range.
      const low  = ((i % 2) === 0) ? -100 : -1074;
      const high = ((i % 2) === 0) ? 100 : 1023;
      const a    = randomNumber(random, low, high);
      const b    = randomNumber(random, low, high);
      const hi   = a * b;

      if (!Number.isFinite(hi) || (hi === 0)) {
        continue;
      }

      expect([a, b, FloatFma.mulLow(a, b, hi)])
        .toStrictEqual([a, b, referenceFma(a, b, -hi)]);
    }
  });
});
