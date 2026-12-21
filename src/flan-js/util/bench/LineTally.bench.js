/**
 * Benchmark cases for `LineTally`: counting the lines and columns of text
 * given in the pieces that 64 KiB chunks of its UTF-8 decode to, as the
 * stream readers count what they decode (`line-tally`), on about 1 MiB of
 * text with each kind of line break (`\n`, `\r\n`, and `\r` alone) and with
 * none, so that what a kind of line break costs shows, reported in
 * nanoseconds per call. `scripts/dev-bench` runs them; see
 * `src/tester/bench/`.
 */

import { LineTally, Utf8, Utf8Decoder } from '@this/util';

/** @type {number} How many bytes a chunk is, as the readers read them. */
const CHUNK_SIZE = 64 * 1024;

/** @type {number} About how many characters each text is. */
const LENGTH = 1024 * 1024;

/**
 * @type {ReadonlyArray<string>} The lines that the text repeats: indented
 * FVAL1, with a character of two, of three, and of four bytes.
 */
const LINES = Object.freeze([
  '[',
  '  {',
  '    name:  "a record",',
  '    count: 12,',
  '    words: ["the", "value", "of"],',
  '    note:  "caf\u00e9, 5 \u20ac, \u{1f600}"',
  '  }',
  ']'
]);

/**
 * Makes the named inputs: the lines joined by each kind of line break, and
 * by a space for none, and repeated to about 1 MiB, as the pieces that its
 * UTF-8 decodes to in chunks.
 *
 * @returns {ReadonlyArray<{ name: string,
 *   input: ReadonlyArray<string> }>} The inputs.
 */
function inputsOf() {
  return Object.freeze([
    ['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r'], ['none', ' ']
  ].map(([name, lineBreak]) => {
    const unit    = LINES.join(lineBreak) + lineBreak;
    const bytes   = Utf8.encode(unit.repeat(Math.ceil(LENGTH / unit.length)));
    const decoder = new Utf8Decoder();
    const pieces  = [];

    for (let at = 0; at < bytes.length; at += CHUNK_SIZE) {
      pieces.push(decoder.decode(bytes.subarray(at, at + CHUNK_SIZE)));
    }

    decoder.finish();

    return Object.freeze({ name, input: Object.freeze(pieces) });
  }));
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   run: (input: *, count: number) => number }>} The cases: each a name,
 *   the inputs, and the function that calls the code under test on one of
 *   them the given number of times, returning the lines counted.
 */
export const CASES = Object.freeze([
  {
    name:        'line-tally',
    kind:        'call',
    callsPerRun: 1,
    inputs:      inputsOf(),
    run:         (pieces, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        const tally = new LineTally();

        for (const piece of pieces) {
          tally.add(piece);
        }

        result += tally.line;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
