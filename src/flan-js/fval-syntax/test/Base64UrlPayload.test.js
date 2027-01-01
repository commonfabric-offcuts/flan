import { Base64Url } from '@this/util';

import { Base64UrlPayload } from '#p/Base64UrlPayload';

/**
 * Gets what is wrong with base64 digits taken together, as the parser reports
 * it for a whole text, as the reference that a payload read run by run is
 * checked against: through `Base64Url`, on the text joined.
 *
 * @param {string} text The digits.
 * @returns {{ bytes: ?Array<number>, standard: ?string, padded: boolean,
 *   problem: ?string }} The bytes (if valid), the first `+` or `/`, whether
 *   there is an `=`, and, if there is neither, the problem `Base64Url`
 *   finds.
 */
function reference(text) {
  const bytes    = Base64Url.decodeElseNull(text);
  const standard = /[+/]/.exec(text)?.[0] ?? null;
  const padded   = text.includes('=');
  const problem  = ((standard !== null) || padded || (bytes !== null))
    ? null
    : (Base64Url.problemOf(text)?.kind ?? null);

  return {
    bytes: (bytes === null) ? null : [...bytes], standard, padded, problem
  };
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
 * Makes random base64url digits.
 *
 * @param {() => number} random The generator.
 * @param {number} length How many.
 * @returns {string} The digits.
 */
function digitsOf(random, length) {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let   result   = '';

  for (let i = 0; i < length; i++) {
    result += alphabet[Math.floor(random() * alphabet.length)];
  }

  return result;
}

/**
 * Reads runs into a new payload, each either by `add()` or (as whitespace-
 * separated runs, when the payload is still decoding, as the parser reads
 * them) by `addRuns()`.
 *
 * @param {Array<string>} runs The runs.
 * @param {(index: number) => boolean} asRuns Whether to add a run (and those
 *   after it, up to the next that is not) by `addRuns()`.
 * @returns {Base64UrlPayload} The payload.
 */
function payloadOf(runs, asRuns = () => false) {
  const payload = new Base64UrlPayload();
  let   pending = [];

  const flush = () => {
    if (pending.length !== 0) {
      payload.addRuns(`\n${pending.join(' \r\n')} `);
      pending = [];
    }
  };

  runs.forEach((run, i) => {
    if (asRuns(i) && payload.isDecoding && !/[+/=]/.test(run)) {
      pending.push(run);
    } else {
      flush();
      payload.add(run);
    }
  });

  flush();

  return payload;
}

/**
 * Checks a payload against the reference for its digits.
 *
 * @param {Base64UrlPayload} payload The payload.
 * @param {string} text The digits, taken together.
 */
function expectAsReference(payload, text) {
  const expected = reference(text);

  expect(payload.digitCount).toBe(text.length);
  expect(payload.standardCharacter).toBe(expected.standard);
  expect(payload.padded).toBe(expected.padded);

  if ((expected.standard === null) && !expected.padded) {
    expect(payload.problem).toBe(expected.problem);
    if (expected.bytes !== null) {
      expect([...payload.bytes]).toStrictEqual(expected.bytes);
    }
  }
}

describe('Base64UrlPayload', () => {
  test('starts with no digits and no problem', () => {
    const payload = new Base64UrlPayload();

    expect(payload.digitCount).toBe(0);
    expect(payload.problem).toBe(null);
    expect(payload.isDecoding).toBe(true);
    expect([...payload.bytes]).toStrictEqual([]);
  });

  test('reads every split of digits into two runs as the reference reads the whole, both ways', () => {
    const random = randomFrom(1);

    for (let length = 1; length <= 40; length++) {
      // Random digits, which are often non-canonical, and the canonical
      // digits of random bytes.
      const texts = [digitsOf(random, length),
        Base64Url.encode(Uint8Array.from(digitsOf(random, length),
          (c) => c.charCodeAt(0)))];

      for (const text of texts) {
        for (let at = 1; at < text.length; at++) {
          const runs = [text.slice(0, at), text.slice(at)];

          expectAsReference(payloadOf(runs), text);
          expectAsReference(payloadOf(runs, () => true), text);
          expectAsReference(payloadOf(runs, (i) => i === 0), text);
          expectAsReference(payloadOf(runs, (i) => i === 1), text);
        }
      }
    }
  });

  test('reads a long run (through `Base64Url`) at every offset in a group, before and after', () => {
    const random = randomFrom(2);

    for (const length of [255, 256, 257, 258, 600]) {
      const bytes = Uint8Array.from(digitsOf(random, length),
        (c) => c.charCodeAt(0));
      const text  = Base64Url.encode(bytes);

      for (const at of [0, 1, 2, 3, 4, 5]) {
        for (const tail of [0, 1, 2, 3, 4]) {
          const end  = text.length - tail;
          const runs = [text.slice(0, at), text.slice(at, end),
            text.slice(end)].filter((r) => r !== '');

          expectAsReference(payloadOf(runs), text);
          expectAsReference(payloadOf(runs, (i) => i !== 1), text);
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

  test.each`
  runs
  ${['AB+C']}
  ${['AB/C']}
  ${['AQ==']}
  ${['AQ', '==']}
  ${['A=', 'B+']}
  ${['AQID', 'AQ=', 'A/']}
  ${['AQID', 'AQ', 'A/', '+A=']}
  ${[`${'A'.repeat(300)}+`]}
  ${[`=${'A'.repeat(300)}`, '/']}
  `('notes the first `+` or `/`, and any `=`, as the reference finds them: $runs', ({ runs }) => {
    expectAsReference(payloadOf(runs), runs.join(''));
    expectAsReference(payloadOf(runs, () => true), runs.join(''));
  });
});
