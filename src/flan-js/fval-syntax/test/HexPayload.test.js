import { HexPayload } from '#p/HexPayload';

/**
 * Decodes hex digits, taken together, the plain way, as the reference that
 * a payload read run by run is checked against.
 *
 * @param {string} digits The digits.
 * @returns {?Array<number>} The bytes, or `null` if `digits` is not an even
 *   number of hex digits.
 */
function referenceDecode(digits) {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(digits)) {
    return null;
  }

  const result = [];

  for (let i = 0; i < digits.length; i += 2) {
    result.push(parseInt(digits.slice(i, i + 2), 16));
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
 * Makes random hex digits, in both cases.
 *
 * @param {() => number} random The generator.
 * @param {number} length How many.
 * @returns {string} The digits.
 */
function digitsOf(random, length) {
  const alphabet = '0123456789abcdefABCDEF';
  let   result   = '';

  for (let i = 0; i < length; i++) {
    result += alphabet[Math.floor(random() * alphabet.length)];
  }

  return result;
}

/**
 * Reads runs into a new payload, each either by `add()` or (as whitespace-
 * separated runs) by `addRuns()`.
 *
 * @param {Array<string>} runs The runs.
 * @param {(index: number) => boolean} asRuns Whether to add a run (and those
 *   after it, up to the next that is not) by `addRuns()`.
 * @returns {HexPayload} The payload.
 */
function payloadOf(runs, asRuns = () => false) {
  const payload = new HexPayload();
  let   pending = [];

  const flush = () => {
    if (pending.length !== 0) {
      payload.addRuns(` ${pending.join('\n ')}\t`);
      pending = [];
    }
  };

  runs.forEach((run, i) => {
    if (asRuns(i)) {
      pending.push(run);
    } else {
      flush();
      expect(payload.add(run)).toBe(true);
    }
  });

  flush();

  return payload;
}

/**
 * Checks a payload against the reference for its digits.
 *
 * @param {HexPayload} payload The payload.
 * @param {string} digits The digits, taken together.
 */
function expectAsReference(payload, digits) {
  const expected = referenceDecode(digits);

  expect(payload.digitCount).toBe(digits.length);
  expect(payload.digits).toBe(digits);
  expect(payload.hasDigitOver).toBe((digits.length % 2) !== 0);

  if (expected !== null) {
    expect([...payload.bytes]).toStrictEqual(expected);
  } else {
    // The bytes of all but the digit over.
    expect([...payload.bytes])
      .toStrictEqual(referenceDecode(digits.slice(0, -1)));
  }
}

describe('HexPayload', () => {
  test('starts with no digits', () => {
    const payload = new HexPayload();

    expect(payload.digitCount).toBe(0);
    expect(payload.digits).toBe('');
    expect(payload.hasDigitOver).toBe(false);
    expect([...payload.bytes]).toStrictEqual([]);
  });

  test('pairs digits across runs', () => {
    expectAsReference(payloadOf(['1', '2']), '12');
    expectAsReference(payloadOf(['1', '23', '4']), '1234');
    expectAsReference(payloadOf(['123']), '123');
    expectAsReference(payloadOf(['1A', 'b', 'C']), '1AbC');
  });

  test('reads every split of digits into two runs as the reference reads the whole, both ways', () => {
    const random = randomFrom(1);

    for (let length = 1; length <= 70; length++) {
      const digits = digitsOf(random, length);

      for (let at = 1; at < length; at++) {
        const runs = [digits.slice(0, at), digits.slice(at)];

        expectAsReference(payloadOf(runs), digits);
        expectAsReference(payloadOf(runs, () => true), digits);
        expectAsReference(payloadOf(runs, (i) => i === 0), digits);
        expectAsReference(payloadOf(runs, (i) => i === 1), digits);
      }
    }
  });

  test('reads a long run (through `Hex`) after and before a digit over, at every split near its ends', () => {
    const random = randomFrom(2);

    for (const length of [255, 256, 257, 600, 601]) {
      const digits = digitsOf(random, length + 6);

      for (const at of [0, 1, 2, 3]) {
        for (const tail of [0, 1, 2, 3]) {
          const end  = digits.length - tail;
          const runs = [digits.slice(0, at), digits.slice(at, end),
            digits.slice(end)].filter((r) => r !== '');

          expectAsReference(payloadOf(runs), digits);
          expectAsReference(payloadOf(runs, (i) => i !== 1), digits);
        }
      }
    }
  });

  test('reads many runs, mixed between the ways, as the reference reads them', () => {
    const random = randomFrom(3);

    for (let trial = 0; trial < 200; trial++) {
      const runs = [];

      for (let i = Math.floor(random() * 12); i >= 0; i--) {
        const long = random() < 0.1;

        runs.push(digitsOf(random,
          1 + Math.floor(random() * (long ? 700 : 12))));
      }

      const pattern = runs.map(() => random() < 0.5);

      expectAsReference(payloadOf(runs, (i) => pattern[i]), runs.join(''));
    }
  });

  test('keeps the case of each digit, uppercase anywhere, for the digits', () => {
    const lower = 'abcdef0123456789'.repeat(40);

    for (const at of [0, 1, 2, 7, 8, 9, 255, 256, 257, 300, lower.length - 1]) {
      const digits = lower.slice(0, at) + lower[at].toUpperCase()
        + lower.slice(at + 1);

      expectAsReference(payloadOf([digits]), digits);
      expectAsReference(payloadOf([digits.slice(0, 5), digits.slice(5)]),
        digits);
      expectAsReference(payloadOf([digits.slice(0, 5), digits.slice(5)],
        (i) => i === 1), digits);
      expectAsReference(payloadOf([digits, 'A']), `${digits}A`);
    }

    expectAsReference(payloadOf(['ABCDEF'.repeat(1000)]), 'ABCDEF'.repeat(1000));
  });

  test.each`
  run
  ${'g'}
  ${'0g'}
  ${'g0'}
  ${'12_34'}
  ${'1z'}
  ${'é'}
  ${`${'0'.repeat(300)}g`}
  ${`g${'0'.repeat(300)}`}
  ${`${'0'.repeat(150)}_${'0'.repeat(150)}`}
  `('returns `false` for a run with a character that is not a hex digit: `$run`', ({ run }) => {
    expect(new HexPayload().add(run)).toBe(false);

    // After a digit over, too.
    const payload = new HexPayload();

    payload.add('1');
    expect(payload.add(run)).toBe(false);
  });
});
