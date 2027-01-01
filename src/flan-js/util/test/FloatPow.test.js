import { FloatPow } from '@this/util';

/**
 * Makes a power of two, exactly, from the bits of its encoding.
 *
 * @param {number} k The exponent, from -1074 to 1023.
 * @returns {number} `2 ** k`.
 */
function pow2(k) {
  const view = new DataView(new ArrayBuffer(8));

  if (k >= -1022) {
    view.setBigUint64(0, BigInt(k + 1023) << 52n);
  } else {
    view.setBigUint64(0, 1n << BigInt(k + 1074));
  }

  return view.getFloat64(0);
}

/**
 * Splits a finite `number` which is not zero into an integer and a power of
 * two.
 *
 * @param {number} x The number.
 * @returns {[bigint, number]} `m` and `e`, with `|x| = m * 2 ** e`.
 */
function decompose(x) {
  const view = new DataView(new ArrayBuffer(8));

  view.setFloat64(0, Math.abs(x));

  const bits     = view.getBigUint64(0);
  const exponent = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);

  return (exponent === 0)
    ? [fraction, -1074]
    : [fraction | (1n << 52n), exponent - 1075];
}

/**
 * Rounds a positive rational `num / den * 2 ** e2` to the nearest `number`,
 * ties to even, with overflow to `Infinity` and gradual underflow, exactly.
 *
 * @param {bigint} num The numerator.
 * @param {bigint} den The denominator.
 * @param {number} e2 The power of two.
 * @returns {number} The rounded value.
 */
function nearest(num, den, e2) {
  const bitLength = (n) => n.toString(2).length;

  // `2 ** top <= value < 2 ** (top + 1)`.
  let top = bitLength(num) - bitLength(den) + e2;

  if ((top >= e2 ? num : num << BigInt(e2 - top))
      < (top >= e2 ? den << BigInt(top - e2) : den)) {
    top--;
  }

  if (top >= 1024) {
    return Infinity;
  }

  // The value in units of `2 ** q`, with its remainder.
  const q       = Math.max(top - 52, -1074);
  const shift   = e2 - q;
  const scaled  = (shift >= 0) ? (num << BigInt(shift)) : num;
  const divisor = (shift >= 0) ? den : (den << BigInt(-shift));
  let   kept    = scaled / divisor;
  const rest    = (scaled % divisor) * 2n;

  if ((rest > divisor) || ((rest === divisor) && ((kept & 1n) === 1n))) {
    kept++;
  }

  return (kept >= (1n << 53n))
    ? Number(kept / 2n) * pow2(q + 1)
    : Number(kept) * pow2(q);
}

/**
 * Computes `x ** n`, for an integer `n`, exactly, and rounds it to the
 * nearest `number`: the reference that the power of integer exponents is
 * checked against.
 *
 * @param {number} x The base, finite and not zero.
 * @param {number} n The exponent, an integer.
 * @returns {number} The power, correctly rounded.
 */
function referenceIntegerPow(x, n) {
  const [m, e] = decompose(x);
  const sign   = ((x < 0) && ((n % 2) !== 0)) ? -1 : 1;
  const power  = m ** BigInt(Math.abs(n));
  const value  = (n >= 0)
    ? nearest(power, 1n, e * n)
    : nearest(1n, power, e * n);

  return sign * value;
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
 * Makes a random `number`, of any magnitude from `2 ** low` to `2 ** high`,
 * and either sign.
 *
 * @param {() => number} random The generator.
 * @param {number} low The least binary exponent.
 * @param {number} high The greatest binary exponent.
 * @returns {number} The number.
 */
function randomNumber(random, low, high) {
  const exponent = low + Math.floor(random() * (high - low));
  const value    = (1 + random()) * pow2(exponent);

  return (random() < 0.5) ? -value : value;
}

describe('FloatPow.pow()', () => {
  // The special cases of ECMA-262's `Number::exponentiate`, of which the
  // first three differ from IEEE 754's `pow`.
  test.each`
    x            | y            | expected
    ${1}         | ${NaN}       | ${NaN}
    ${1}         | ${Infinity}  | ${NaN}
    ${-1}        | ${-Infinity} | ${NaN}
    ${NaN}       | ${0}         | ${1}
    ${NaN}       | ${-0}        | ${1}
    ${Infinity}  | ${-0}        | ${1}
    ${NaN}       | ${1}         | ${NaN}
    ${Infinity}  | ${0.5}       | ${Infinity}
    ${Infinity}  | ${-0.5}      | ${0}
    ${-Infinity} | ${3}         | ${-Infinity}
    ${-Infinity} | ${2}         | ${Infinity}
    ${-Infinity} | ${-3}        | ${-0}
    ${-Infinity} | ${-0.5}      | ${0}
    ${0}         | ${3}         | ${0}
    ${0}         | ${-3}        | ${Infinity}
    ${-0}        | ${3}         | ${-0}
    ${-0}        | ${0.5}       | ${0}
    ${-0}        | ${-3}        | ${-Infinity}
    ${-0}        | ${-2}        | ${Infinity}
    ${2}         | ${Infinity}  | ${Infinity}
    ${-0.5}      | ${Infinity}  | ${0}
    ${2}         | ${-Infinity} | ${0}
    ${0.5}       | ${-Infinity} | ${Infinity}
    ${-8}        | ${1 / 3}     | ${NaN}
    ${-2}        | ${-1.5}      | ${NaN}
  `('gives $expected for $x ** $y, a special case', ({ x, y, expected }) => {
    expect(FloatPow.pow(x, y)).toBe(expected);
  });

  // Powers which round, each checked against CORE-MATH's `cr_pow()` and
  // against mpmath at several hundred bits; among them some halfway between
  // two `number`s (`9 ** 17`), some which overflow or underflow, and some
  // which only the second or third phase decides.
  test.each`
    x                         | y                       | expected
    ${2}                      | ${-1}                   | ${0.5}
    ${4}                      | ${0.5}                  | ${2}
    ${8}                      | ${1 / 3}                | ${2}
    ${1.7976931348623157e308} | ${0.5}                  | ${1.3407807929942596e+154}
    ${15}                     | ${-0.5}                 | ${0.25819888974716115}
    ${98.5}                   | ${1.1}                  | ${155.87621567318706}
    ${4.5}                    | ${17}                   | ${127236798856.0987}
    ${9}                      | ${17}                   | ${16677181699666568}
    ${-9}                     | ${17}                   | ${-16677181699666568}
    ${43291044225}            | ${1.5}                  | ${9007351116674624}
    ${10}                     | ${400}                  | ${Infinity}
    ${-10}                    | ${401}                  | ${-Infinity}
    ${10}                     | ${-400}                 | ${0}
    ${-10}                    | ${-401}                 | ${-0}
    ${2}                      | ${1024}                 | ${Infinity}
    ${2}                      | ${1023.9999999999999}   | ${1.7976931348621742e+308}
    ${2}                      | ${-1023.5}              | ${7.866824069956793e-309}
    ${2}                      | ${-1074}                | ${5e-324}
    ${2}                      | ${-1075}                | ${0}
    ${-2}                     | ${-1075}                | ${-0}
    ${1.0000000000000002}     | ${4503599627370496}     | ${2.718281828459045}
    ${0.9999999999999999}     | ${-9007199254740992}    | ${2.7182818284590455}
    ${1.9441891799601}        | ${886}                  | ${6.642481072103366e+255}
    ${1.2731236610317105}     | ${51}                   | ${223048.89138861696}
    ${3.34836298044038}       | ${0.3125}               | ${1.4588484092575893}
    ${1988580363009869}       | ${0.3125}               | ${60366.32440738044}
  `('gives $expected for $x ** $y', ({ x, y, expected }) => {
    expect(FloatPow.pow(x, y)).toBe(expected);
  });

  test('gives each of a sample of CORE-MATH\'s worst cases correctly rounded', () => {
    // From CORE-MATH's `src/binary64/pow/pow.wc` (MIT; at the commit which this
    // package's `README.md` gives): 24 which the third phase decides, 12 exact
    // or halfway between two `number`s, 12 which the second phase decides, and
    // 2 near `1.0` whose third phase is too near a boundary to decide. Each
    // expected value is CORE-MATH's, and mpmath's at several hundred bits.
    const cases = [
      [1988580363009869, 0.3125, 60366.32440738044],
      [4.359503785025154e-152, 7.963826968997128e-19, 0.9999999999999998],
      [2.472982660326864e+80, -2.9987835221162114e-19, 0.9999999999999999],
      [3.248537475533521e-231, -1.045961352322574e-18, 1.0000000000000007],
      [6.707320370036153e-151, 1.123749275120973e-18, 0.9999999999999997],
      [8.162713189775617e+290, 8.287111008113941e-19, 1.0000000000000004],
      [2.7793943509864634e+196, -1.595398719878181e-18, 0.9999999999999993],
      [2.4148760596348687e-139, 1.2174349367591766e-18, 0.9999999999999996],
      [1.4513225982322325e-73, 3.309825714313739e-19, 1],
      [4.0334877856272135e+247, 2.920957216068481e-18, 1.0000000000000016],
      [3.035462301776481e-150, -9.674376162413294e-19, 1.0000000000000004],
      [1.735131446721577e-259, -2.049693686000437e-18, 1.000000000000001],
      [6.906398647918953e+266, 2.7104168350873205e-18, 1.0000000000000018],
      [2.955705779797619e-148, -1.634128293400164e-18, 1.0000000000000004],
      [1.9349668008059623e-213, 1.2467016415382344e-18, 0.9999999999999993],
      [8.494770165587698e-280, 1.6413593511945471e-18, 0.9999999999999989],
      [1.1453505676865657e+258, -2.5223735471824017e-18, 0.9999999999999986],
      [4.136098121018233e+100, 1.437626924003581e-18, 1.0000000000000002],
      [2.7243889763097942e-253, 1.6227094410528373e-18, 0.999999999999999],
      [2.200792272394005e-218, 1.6614310616343752e-18, 0.9999999999999991],
      [5.518279811564282e-288, 2.0981287023207745e-18, 0.9999999999999986],
      [1.2711085607342026e+303, 5.567633715079154e-18, 1.000000000000004],
      [5.974466442408853e-146, -2.3241014466829093e-18, 1.0000000000000009],
      [0.9999999999999963, -0.8181818181818155, 1.0000000000000029],
      [1.7031839360032603e-108, 3, 5e-324],
      [7.922816251426434e+28, -10.375, 1.4932217896051502e-300],
      [18446744073709552000, -15.5625, 1.4932217896051502e-300],
      [18446744073709552000, -16.359375, 6.63123685e-316],
      [9.789404318544052e+284, 1.0625, 6.3486083003290725e+302],
      [28257610000, 1.75, 1947542738810000000],
      [1.4176144918214656e-102, 3, 2.8488818125172095e-306],
      [1.0892600852459645e-33, 4, 1.407752666700157e-132],
      [2.0198409347174744e+49, 5, 3.361908177084258e+246],
      [-4.7295280521365474e-39, 8, 2.5034703135725638e-307],
      [6.769288112391425e-126, 2.5, 1.19222300314e-313],
      [-1.2629105101860532e-62, 5, -3.21264610548006e-310],
      [0.5011186514041637, 0.8289905866932228, 0.5639668213623856],
      [5.439728023189003e-177, 1.8125, 3.317e-320],
      [-6.289042905705244e-35, 9, -1.539079376126789e-308],
      [0.5178151867964931, 10, 0.0013859508698140018],
      [0.9722522715716264, 531, 3.240643185375738e-7],
      [1.851030660023484, 958, 1.5213902962870384e+256],
      [0.8833345451976643, 1423, 2.168607695524095e-77],
      [1.2581534348854393, 2096, 1.1006305294413622e+209],
      [1.0128770154588338, 3055, 94573106990236130],
      [1.0003314414104991, 4449, 4.368145377946855],
      [0.9182301180293558, 6486, 5.054133133990829e-241],
      [0.9294966999082305, 9380, 1.4616841148723759e-298],
      [0.9999999999999999, 5e-324, 1],
      [2.225073858507201e-308, -2.2250738585072014e-308, 1]
    ];

    for (const [x, y, expected] of cases) {
      expect([x, y, FloatPow.pow(x, y)]).toStrictEqual([x, y, expected]);
    }
  });

  test('gives powers to integer exponents as the exact reference does', () => {
    const random = randomFrom(0x5eed_0f_9);

    for (let i = 0; i < 3000; i++) {
      // Bases of all sizes, and near 1; exponents mostly small, so that a
      // power is often exact or halfway between two `number`s, and some
      // larger.
      const x = (i % 3 === 0)
        ? 1 + randomNumber(random, -52, -10)
        : randomNumber(random, -60, 60);
      const n = (i % 5 === 0)
        ? Math.floor(random() * 2000) - 1000
        : Math.floor(random() * 80) - 40;

      if (n === 0) {
        continue;
      }

      expect([x, n, FloatPow.pow(x, n)])
        .toStrictEqual([x, n, referenceIntegerPow(x, n)]);
    }
  });

  test('gives exact powers of exact roots exactly, and halfway ones to even', () => {
    // `(m ** 2) ** 0.5`, `(m ** 4) ** 0.25`, `(m ** 2) ** 1.5`, and
    // `(m ** 4) ** 0.75`, for odd `m`, which are exact where `m ** 3` fits
    // in 53 bits, and halfway between two `number`s where it has 54.
    const random = randomFrom(0x0dd_b45e);

    for (let i = 0; i < 400; i++) {
      const m  = 1 + (2 * Math.floor(random() * 131071));
      const bm = BigInt(m);

      expect(FloatPow.pow(m * m, 0.5)).toBe(m);
      expect(FloatPow.pow(m * m, 1.5)).toBe(nearest(bm ** 3n, 1n, 0));

      if ((m * m * m * m) < pow2(53)) {
        expect(FloatPow.pow(m * m * m * m, 0.25)).toBe(m);
        expect(FloatPow.pow(m * m * m * m, 0.75)).toBe(m * m * m);
      }
    }

    for (let m = 208065; m < 208065 + 200; m += 2) {
      const bm = BigInt(m);

      expect(FloatPow.pow(m * m, 1.5)).toBe(nearest(bm ** 3n, 1n, 0));
      expect(FloatPow.pow(m * m, -1.5)).toBe(nearest(1n, bm ** 3n, 0));
    }
  });

  test('gives the sign of a negative base\'s odd and even integer powers', () => {
    expect(FloatPow.pow(-3, 3)).toBe(-27);
    expect(FloatPow.pow(-3, 4)).toBe(81);
    expect(FloatPow.pow(-0.5, -3)).toBe(-8);
    expect(FloatPow.pow(-1.5, pow2(53))).toBe(Infinity);
    expect(FloatPow.pow(-1.5, pow2(53) + 2)).toBe(Infinity);
    expect(FloatPow.pow(-1.5, -pow2(60))).toBe(0);
    expect(FloatPow.pow(-1, pow2(60))).toBe(1);
    expect(FloatPow.pow(-1, pow2(52) + 1)).toBe(-1);
  });
});
