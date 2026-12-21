/**
 * Benchmark cases for decoding UTF-8: `Utf8.decode()` of bytes taken whole
 * (`utf8-decode`), as a `blob` given to a data format's `parse` is, and
 * `Utf8Decoder` over the same bytes in 64 KiB chunks
 * (`utf8-decode-chunked`), as the tools and the stream readers decode what
 * they read. Each is timed on about 1 MiB of text with each kind of line
 * break (`\n`, `\r\n`, and `\r` alone) and with none, so that what a kind of
 * line break costs shows, and reported in nanoseconds per call.
 * `scripts/dev-bench` runs them; see `src/tester/bench/`.
 */

import { Utf8, Utf8Decoder } from '@this/util';

/** @type {number} How many bytes a chunk is, as the tools read them. */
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
 * by a space for none, and repeated to about 1 MiB, as UTF-8, whole and in
 * chunks.
 *
 * @returns {ReadonlyArray<{ name: string, input: { bytes: Uint8Array,
 *   chunks: ReadonlyArray<Uint8Array> } }>} The inputs.
 */
function inputsOf() {
  return Object.freeze([
    ['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r'], ['none', ' ']
  ].map(([name, lineBreak]) => {
    const unit   = LINES.join(lineBreak) + lineBreak;
    const bytes  = Utf8.encode(unit.repeat(Math.ceil(LENGTH / unit.length)));
    const chunks = [];

    for (let at = 0; at < bytes.length; at += CHUNK_SIZE) {
      chunks.push(bytes.subarray(at, at + CHUNK_SIZE));
    }

    return Object.freeze({
      name,
      input: Object.freeze({ bytes, chunks: Object.freeze(chunks) })
    });
  }));
}

/** @type {ReadonlyArray<{ name: string, input: * }>} The inputs. */
const INPUTS = inputsOf();

/**
 * @type {ReadonlyArray<{ name: string, kind: string, callsPerRun?: number,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   run: (input: *, count: number) => number }>} The cases: each a name,
 *   the inputs, and the function that calls the code under test on one of
 *   them the given number of times, returning the total length of the
 *   results.
 */
export const CASES = Object.freeze([
  {
    name:        'utf8-decode',
    kind:        'call',
    callsPerRun: 1,
    inputs:      INPUTS,
    run:         ({ bytes }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Utf8.decode(bytes).length;
      }
      return result;
    }
  },
  {
    name:        'utf8-decode-chunked',
    kind:        'call',
    callsPerRun: 1,
    inputs:      INPUTS,
    run:         ({ chunks }, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        const decoder = new Utf8Decoder();

        for (const chunk of chunks) {
          result += decoder.decode(chunk).length;
        }

        result += decoder.finish().length;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
