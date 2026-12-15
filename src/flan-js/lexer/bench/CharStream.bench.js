/**
 * Benchmark cases for `CharStream` and the tokenizers over it, by memory: a
 * text that is one long token (a string literal, a run of hex or base64
 * digits, an `int` literal, an FVJ1 state), each within the implementation's
 * limits, read as `fvi` reads a file (in 64 KiB chunks,
 * decoded as UTF-8 as they arrive) by the FVAL1, JSON, and FVJ1 parsers,
 * reported as the heap's peak growth while it is read, in bytes per
 * character of the text. A token spans many chunks, so this is what shows
 * the cost of holding a token across them, which no throughput case does.
 * `scripts/dev-bench` measures them; see `src/tester/bench/`.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { FabricInt } from '@this/data-model';
import { Utf8, Utf8Decoder } from '@this/util';

/** @type {number} How many bytes `fvi` reads at a time. */
const CHUNK_SIZE = 64 * 1024;

/**
 * @type {number} About how many characters each text is, but for an FVJ1
 * `BigInt@1` state (see {@link BIGINT_UNITS}).
 */
const LENGTH = 8 * 1024 * 1024;

/**
 * @type {string} The hex digits of the largest `int` the implementation
 * reads, `FabricInt.MAX_BITS` bits of ones, which follow the leading zeros
 * of the hex `int` literal: zeros are not significant, so they make the
 * token long without making the `int` too large.
 */
const HEX_INT_DIGITS = 'f'.repeat(FabricInt.MAX_BITS / 4);

/**
 * @type {number} How many times an FVJ1 `BigInt@1` state repeats its unit,
 * `f39_`, which is the bytes `7f 7f 7f`: as many as keep the `int` within
 * `FabricInt.MAX_BITS` bits, 23 bits for the first unit and 24 for each
 * other. A state is minimal, so it cannot be made longer with leading
 * zeros, as the hex `int` literal is: this text is about 87 thousand
 * characters, not {@link LENGTH}.
 */
const BIGINT_UNITS = Math.floor((FabricInt.MAX_BITS + 1) / 24);

/**
 * Decodes bytes in chunks, as `fvi` reads a file, calling a function as each
 * chunk is taken.
 *
 * @param {Uint8Array} bytes The bytes.
 * @param {() => void} sample The function.
 * @yields {string} Each chunk's text.
 */
function* chunksOf(bytes, sample) {
  const decoder = new Utf8Decoder();

  for (let at = 0; at < bytes.length; at += CHUNK_SIZE) {
    const text = decoder.decode(bytes.subarray(at, at + CHUNK_SIZE));

    sample();

    if (text !== '') {
      yield text;
    }
  }

  decoder.finish();
}

/**
 * Makes a text of one unit repeated, between a start and an end, about
 * {@link LENGTH} characters long in all.
 *
 * @param {string} start The start.
 * @param {string} unit The unit.
 * @param {string} end The end.
 * @returns {string} The text.
 */
function textOf(start, unit, end) {
  return start + unit.repeat(Math.floor(LENGTH / unit.length)) + end;
}

/**
 * Makes one of {@link INPUTS}.
 *
 * @param {string} name The name, for the report.
 * @param {{ parseOne: function(*): * }} parser The parser that reads it.
 * @param {() => string} text A function that makes the text.
 * @returns {{ name: string, input: { parser: { parseOne: function(*): * },
 *   text: () => string } }} The input, frozen.
 */
function inputOf(name, parser, text) {
  return Object.freeze({ name, input: Object.freeze({ parser, text }) });
}

/**
 * @type {ReadonlyArray<{ name: string,
 *   input: { parser: { parseOne: function(*): * }, text: () => string } }>}
 *   The texts, each with its name for the report, the parser that reads it,
 *   and a function that makes it.
 */
const INPUTS = Object.freeze([
  inputOf('fval1-string',         Fval1Parser, () => textOf('"', 'a', '"')),
  inputOf('fval1-string-astral',  Fval1Parser, () => textOf('"', '\u{1f600}', '"')),
  inputOf('fval1-string-escapes', Fval1Parser, () => textOf('"', '\\n', '"')),
  inputOf('fval1-string-unicode', Fval1Parser, () => textOf('"', '\\u{1f600}', '"')),
  inputOf('fval1-string-lines',   Fval1Parser,
    () => textOf('"""\r\n', 'ab\r\n', '"""')),
  inputOf('fval1-hex',            Fval1Parser, () => textOf('#0x[', 'a1', ']')),
  inputOf('fval1-hex-grouped',    Fval1Parser, () => textOf('#0x [', ' 0123abcd', ' ]')),
  inputOf('fval1-base64',         Fval1Parser, () => textOf('#base64[', 'AQID', ']')),
  inputOf('fval1-base64-lines',   Fval1Parser, () => textOf('#base64 [', `\n  ${'AQID'.repeat(12)}`, '\n]')),
  inputOf('fval1-hash',           Fval1Parser, () => textOf('#base64[fid1:', 'AQID', ']')),
  inputOf('fval1-int-hex',        Fval1Parser, () => textOf('0x', '0', HEX_INT_DIGITS)),
  inputOf('json-string',          JsonParser,  () => textOf('"', 'a', '"')),
  inputOf('json-string-escapes',  JsonParser,  () => textOf('"', '\\u00e9', '"')),
  inputOf('fvj1-bytes',           Fvj1Parser,  () => textOf('fvj1:{"/Bytes@1":"', 'AQID', '"}')),
  inputOf('fvj1-bigint',          Fvj1Parser,
    () => `fvj1:{"/BigInt@1":"${'f39_'.repeat(BIGINT_UNITS)}"}`)
]);

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   inputs: ReadonlyArray<{ name: string, input: * }>,
 *   prepare: (input: *) => *,
 *   run: (prepared: *, sample: () => void) => number }>}
 *   The cases: each a memory case, with its inputs, what to make of an input
 *   before measuring (the text's UTF-8 bytes and length), and the reading
 *   function, which returns the length of the text it read.
 */
export const CASES = Object.freeze([
  {
    name:    'long-token',
    kind:    'memory',
    inputs:  INPUTS,
    prepare: ({ parser, text }) => {
      const t = text();

      return { parser, bytes: Utf8.encode(t), length: t.length };
    },
    run: ({ parser, bytes, length }, sample) => {
      const value = parser.parseOne(chunksOf(bytes, sample));

      // With the value still held.
      sample();

      return (value === null) ? 0 : length;
    }
  }
].map((c) => Object.freeze(c)));
