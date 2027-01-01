import { Qint } from '#p/Qint';

/**
 * Makes a power of two, exactly, from the bits of its encoding.
 *
 * @param {number} k The exponent, from -1074 to 1023.
 * @returns {number} `2 ** k`.
 */
function pow2(k) {
  const view = new DataView(new ArrayBuffer(8));

  view.setBigUint64(0, (k >= -1022)
    ? (BigInt(k + 1023) << 52n)
    : (1n << BigInt(k + 1074)));
  return view.getFloat64(0);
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

describe('Qint', () => {
  test('converts a `number` and back, exactly, subnormals included', () => {
    const random = randomFrom(0x9e7);

    for (let i = 0; i < 2000; i++) {
      const exponent = Math.floor(random() * 2097) - 1074;
      const sign     = (random() < 0.5) ? -1 : 1;
      const x        = sign * (1 + random()) * pow2(Math.min(exponent, 1022));

      expect(Qint.fromNumber(x).toNumber()).toBe(x);
    }

    expect(Qint.fromNumber(5e-324).toNumber()).toBe(5e-324);
    expect(Qint.fromNumber(-Number.MAX_VALUE).toNumber())
      .toBe(-Number.MAX_VALUE);
  });

  test('rounds to the nearest `number`, ties to even', () => {
    // `1 + 2 ** -53`, halfway between `1.0` and the next `number`; the same
    // a little more; and `-(1 + 3 * 2 ** -53)`, halfway again.
    expect(Qint.fromLimbs(0x8000_0000_0000_0400n, 0n, 0n, 0n, 0, 0).toNumber())
      .toBe(1);
    expect(Qint.fromLimbs(0x8000_0000_0000_0400n, 0n, 0n, 1n, 0, 0).toNumber())
      .toBe(1 + pow2(-52));
    expect(Qint.fromLimbs(0x8000_0000_0000_0c00n, 0n, 0n, 0n, 0, 1).toNumber())
      .toBe(-(1 + pow2(-51)));
  });

  test('adds, multiplies, and truncates to an integer', () => {
    const a = Qint.fromNumber(1.5);
    const b = Qint.fromNumber(2.5);

    expect(a.mul(b).toNumber()).toBe(3.75);
    expect(a.add(Qint.fromNumber(-0.25)).toNumber()).toBe(1.25);
    expect(a.add(Qint.fromNumber(-1.5))).toBe(Qint.ZERO);
    expect(b.mulInt(-3).toNumber()).toBe(-7.5);
    expect(Qint.fromNumber(12345.75).toInteger()).toBe(12345);
    expect(Qint.fromNumber(-12345.75).toInteger()).toBe(-12345);
    expect(Qint.fromNumber(0.75).toInteger()).toBe(0);
  });
});
