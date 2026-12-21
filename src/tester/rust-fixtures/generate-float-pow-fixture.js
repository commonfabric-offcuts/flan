/**
 * Generates the bit-level `float_pow` cross-check fixture
 * (`src/flan-rust/flan-util/src/float_pow/js_results.txt`) from the built JS
 * `FloatPow.pow`. Usage:
 *
 *     scripts/dev-build --js
 *     node src/tester/rust-fixtures/generate-float-pow-fixture.js \
 *         <project-dir> [<out-file>]
 *
 * Writes to `<out-file>` if given, or stdout otherwise. Exits 0 on success, 2
 * on usage error.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { argv, exit, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';

const CANONICAL_NAN_BITS = 0x7ff8_0000_0000_0000n;
const MASK_64            = 0xffff_ffff_ffff_ffffn;
const SEED               = 0x466c_616e_506f_7731n; // "FlanPow1"

const f64Buf  = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

/**
 * Converts a `number` to its IEEE 754 binary64 bit pattern.
 *
 * @param {number} value The number.
 * @returns {bigint} Unsigned 64-bit pattern (NaN canonicalized).
 */
function toBits(value) {
  if (Number.isNaN(value)) {
    return CANONICAL_NAN_BITS;
  }

  f64View.setFloat64(0, value, false);
  return f64View.getBigUint64(0, false);
}

/**
 * Converts an unsigned 64-bit IEEE 754 bit pattern to a `number`.
 *
 * @param {bigint} bits The 64-bit pattern.
 * @returns {number} The number.
 */
function fromBits(bits) {
  f64View.setBigUint64(0, bits & MASK_64, false);
  return f64View.getFloat64(0, false);
}

/**
 * Formats an unsigned 64-bit integer as 16 lowercase hex digits.
 *
 * @param {bigint} bits The bit pattern.
 * @returns {string} 16-char hex string.
 */
function hex64(bits) {
  return (bits & MASK_64).toString(16).padStart(16, '0');
}

/**
 * Deterministic xorshift64* PRNG.
 *
 * @param {bigint} seed Initial non-zero seed.
 * @returns {() => bigint} Generator of unsigned 64-bit integers.
 */
function makeRng(seed) {
  let state = seed & MASK_64;

  return () => {
    state ^= state >> 12n;
    state ^= (state << 25n) & MASK_64;
    state ^= state >> 27n;
    return (state * 0x2545_f491_4f6c_dd1dn) & MASK_64;
  };
}

/**
 * Builds the deterministic list of `(x, y)` pairs covering ECMA-262 special
 * cases, exact/halfway powers, CORE-MATH worst cases (including 256-bit
 * third-phase cases), near-1 bases, subnormal/overflow/underflow boundaries,
 * and arbitrary binary64 bit patterns.
 *
 * @returns {Array<[number, number]>} Input pairs.
 */
function collectPairs() {
  /** @type {Array<[number, number]>} */
  const pairs = [];
  const next  = makeRng(SEED);

  // 1. Special values Cartesian product (32 x 32 = 1024).
  const specials = [
    0.0,
    -0.0,
    1.0,
    -1.0,
    2.0,
    -2.0,
    0.5,
    -0.5,
    3.0,
    -3.0,
    0.25,
    1.5,
    -1.5,
    Infinity,
    -Infinity,
    NaN,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    fromBits(0x0010_0000_0000_0000n), // smallest normal
    fromBits(0x000f_ffff_ffff_ffffn), // largest subnormal
    fromBits(0x3fef_ffff_ffff_ffffn), // 1 - 2^-53
    fromBits(0x3ff0_0000_0000_0001n), // 1 + 2^-52
    fromBits(0xbfef_ffff_ffff_ffffn), // -(1 - 2^-53)
    fromBits(0xbff0_0000_0000_0001n), // -(1 + 2^-52)
    fromBits(0x433f_ffff_ffff_ffffn), // 2^53 - 1
    fromBits(0x4340_0000_0000_0000n), // 2^53
    1e308,
    -1e308,
    1e-308,
    -1e-308
  ];

  for (const x of specials) {
    for (const y of specials) {
      pairs.push([x, y]);
    }
  }

  // 2. All 50 CORE-MATH `pow.wc` cases from `FloatPow.test.js`, including 24
  //    decided in the 256-bit third phase, 12 exact/halfway, 12 second phase,
  //    and 2 near `1.0`.
  /** @type {Array<[number, number]>} */
  const coreMathWorst = [
    [1988580363009869, 0.3125],
    [4.359503785025154e-152, 7.963826968997128e-19],
    [2.472982660326864e+80, -2.9987835221162114e-19],
    [3.248537475533521e-231, -1.045961352322574e-18],
    [6.707320370036153e-151, 1.123749275120973e-18],
    [8.162713189775617e+290, 8.287111008113941e-19],
    [2.7793943509864634e+196, -1.595398719878181e-18],
    [2.4148760596348687e-139, 1.2174349367591766e-18],
    [1.4513225982322325e-73, 3.309825714313739e-19],
    [4.0334877856272135e+247, 2.920957216068481e-18],
    [3.035462301776481e-150, -9.674376162413294e-19],
    [1.735131446721577e-259, -2.049693686000437e-18],
    [6.906398647918953e+266, 2.7104168350873205e-18],
    [2.955705779797619e-148, -1.634128293400164e-18],
    [1.9349668008059623e-213, 1.2467016415382344e-18],
    [8.494770165587698e-280, 1.6413593511945471e-18],
    [1.1453505676865657e+258, -2.5223735471824017e-18],
    [4.136098121018233e+100, 1.437626924003581e-18],
    [2.7243889763097942e-253, 1.6227094410528373e-18],
    [2.200792272394005e-218, 1.6614310616343752e-18],
    [5.518279811564282e-288, 2.0981287023207745e-18],
    [1.2711085607342026e+303, 5.567633715079154e-18],
    [5.974466442408853e-146, -2.3241014466829093e-18],
    [0.9999999999999963, -0.8181818181818155],
    [1.7031839360032603e-108, 3],
    [7.922816251426434e+28, -10.375],
    [18446744073709552000, -15.5625],
    [18446744073709552000, -16.359375],
    [9.789404318544052e+284, 1.0625],
    [28257610000, 1.75],
    [1.4176144918214656e-102, 3],
    [1.0892600852459645e-33, 4],
    [2.0198409347174744e+49, 5],
    [-4.7295280521365474e-39, 8],
    [6.769288112391425e-126, 2.5],
    [-1.2629105101860532e-62, 5],
    [0.5011186514041637, 0.8289905866932228],
    [5.439728023189003e-177, 1.8125],
    [-6.289042905705244e-35, 9],
    [0.5178151867964931, 10],
    [0.9722522715716264, 531],
    [1.851030660023484, 958],
    [0.8833345451976643, 1423],
    [1.2581534348854393, 2096],
    [1.0128770154588338, 3055],
    [1.0003314414104991, 4449],
    [0.9182301180293558, 6486],
    [0.9294966999082305, 9380],
    [0.9999999999999999, 5e-324],
    [2.225073858507201e-308, -2.2250738585072014e-308]
  ];

  for (const pair of coreMathWorst) {
    pairs.push(pair);
    // Also probe +/- 1 ULP on `y` around the third-phase worst cases.
    const yBits = toBits(pair[1]);
    if (yBits > 1n && yBits < 0x7fef_ffff_ffff_ffffn) {
      pairs.push([pair[0], fromBits(yBits - 1n)]);
      pairs.push([pair[0], fromBits(yBits + 1n)]);
    }
  }

  // 3. Exact and halfway integer / rational powers and negative parity.
  for (let m = 208065; m < 208105; m += 2) {
    const m2 = m * m;
    pairs.push([m2, 0.5], [m2, 1.5], [m2, -1.5], [-m, 3], [-m, 4]);
  }

  for (const x of [9, -9, 15, 2.5, 4.5, 1.5, -1.5, 10, -10]) {
    for (const y of [17, -17, 1.5, -1.5, 0.5, -0.5, 1 / 3, 2 / 3, 0.3125]) {
      pairs.push([x, y]);
    }
  }

  // 4. Near-1 bases with large and tiny exponents (including 256-bit near-1
  //    boundaries and `e` limits).
  for (let d = -8; d <= 8; d++) {
    const x = fromBits(0x3ff0_0000_0000_0000n + BigInt(d));
    for (const e of [
      -60, -56, -53, -52, -30, -1, 0, 1, 10, 30, 51, 52, 53, 56, 60
    ]) {
      const y = 2 ** e;
      pairs.push([x, y], [x, -y], [x, y + 1], [x, -y - 1]);
    }
  }

  // 5. Subnormal, underflow, and overflow boundaries.
  for (let i = 0; i < 120; i++) {
    const k = -1075 + i;
    pairs.push([2, k], [-2, k], [2, k + 0.5], [2, k + 0.25], [2, k + 0.75]);
  }

  for (let i = 0; i < 64; i++) {
    const x = fromBits(0x3ff0_0000_0000_0000n + BigInt(i * 1024 + 1));
    pairs.push([x, 1023.9999999999999], [x, -1074.5]);
  }

  // 6. Random binary64 pairs spanning normal, subnormal, negative-integer, and
  //    near-1 regimes.
  for (let i = 0; i < 800; i++) {
    const rx = next();
    const ry = next();

    if (i % 4 === 0) {
      // Moderate finite positives.
      const xExp = BigInt(960 + Number(rx % 128n));
      const yExp = BigInt(1015 + Number(ry % 16n));
      const x    = fromBits((xExp << 52n) | (rx & 0x000f_ffff_ffff_ffffn));
      const y    = fromBits(
        ((ry & 1n) << 63n)
          | (yExp << 52n)
          | ((ry >> 1n) & 0x000f_ffff_ffff_ffffn)
      );
      pairs.push([x, y]);
    } else if (i % 4 === 1) {
      // Negative base with integer exponent.
      const xExp = BigInt(990 + Number(rx % 64n));
      const x    = -fromBits((xExp << 52n) | (rx & 0x000f_ffff_ffff_ffffn));
      const y    = Number((ry % 401n) - 200n);
      pairs.push([x, y]);
    } else if (i % 4 === 2) {
      // Subnormal base or tiny exponent.
      const x = fromBits(rx & 0x000f_ffff_ffff_ffffn);
      const y = Number((ry % 21n) - 10n) / 4;
      pairs.push([x, y]);
    } else {
      // Arbitrary bit patterns.
      pairs.push([fromBits(rx), fromBits(ry)]);
    }
  }

  // Deduplicate by exact `(x_bits, y_bits)` preserving order.
  const seen = new Set();
  /** @type {Array<[number, number]>} */
  const unique = [];

  for (const [x, y] of pairs) {
    const key = `${hex64(toBits(x))} ${hex64(toBits(y))}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push([x, y]);
    }
  }

  return unique;
}

/**
 * Entry point.
 *
 * @returns {Promise<number>} Exit status.
 */
async function main() {
  const projectDir = argv[2];
  const outFile    = argv[3];

  if (!projectDir || (argv.length > 4)) {
    console.error(
      'Usage: node generate-float-pow-fixture.js <project-dir> [<out-file>]'
    );
    return 2;
  }

  const utilUrl = pathToFileURL(
    join(projectDir, 'out/flan-js/node_modules/@this/util/index.js')
  ).href;
  const { FloatPow } = await import(utilUrl);

  const pairs = collectPairs();
  const lines = [
    '# Bit-level cross-check results for `flan_util::float_pow` against JS',
    '# `FloatPow.pow` (`src/flan-js/util/export/FloatPow.js`).',
    '#',
    '# Generated by:',
    '#   scripts/dev-build --js',
    '#   node src/tester/rust-fixtures/generate-float-pow-fixture.js \\',
    '#     . src/flan-rust/flan-util/src/float_pow/js_results.txt',
    '#',
    '# Why checked in: `cargo test` cannot run Node at test time, so this file',
    '# serves as a deterministic bit-level oracle against the JS implementation',
    '# across ECMA-262 special cases, exact/halfway powers, all 50 CORE-MATH',
    '# `pow.wc` cases (including 24 decided in the 256-bit third phase), near-1',
    '# limits, subnormal/overflow boundaries, and arbitrary binary64 patterns',
    `# (${pairs.length} rows, xorshift64* seed 0x466c616e506f7731).`,
    '#',
    '# What would let it go: shared `flan` conformance cases printing each',
    '# `x ** y` (or its IEEE 754 bits), once the Rust `flan` runs them.',
    '#',
    '# Each non-comment line is three 16-hex-digit IEEE 754 binary64 patterns:',
    '#   <x_bits> <y_bits> <result_bits>',
    '# with NaN results canonicalized to `7ff8000000000000`.'
  ];

  for (const [x, y] of pairs) {
    const r = FloatPow.pow(x, y);
    lines.push(`${hex64(toBits(x))} ${hex64(toBits(y))} ${hex64(toBits(r))}`);
  }

  const text = `${lines.join('\n')}\n`;

  if (outFile) {
    writeFileSync(outFile, text, 'utf-8');
  } else {
    stdout.write(text);
  }

  return 0;
}

exit(await main());
