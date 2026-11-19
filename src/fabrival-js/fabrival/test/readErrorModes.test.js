/**
 * Checks the two `errors` read options against each other over every input
 * the conformance suite reads: each input text of a recognized command (its
 * stdin, its `--read-from` files, its `--read-value` texts), for the format
 * the command reads it as, through `parseOne()` and `parseStream()`, given
 * whole and one character at a time. The conformance run proves the located
 * errors (the default) are the specified ones; this proves that the minimal
 * ones are the same errors with no line or column: the same values read
 * before the error, the same message less its location, and the same value
 * index. It also proves that chunking changes nothing, in either mode.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser, JsoncParser } from '@this/codec-json';
import { FabrivalSyntaxError } from '@this/error';
import { Utf8 } from '@this/util';
import { CaseFile } from 'fabrival-tester/conformance/CaseFile.js';
import { CommandLine } from 'fabrival-tester/conformance/CommandLine.js';
import { ValuesDecoder } from 'fabrival-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';

const files = CaseFile.parseAll(
  CONFORMANCE_FILES, ValuesDecoder.forLibrary({ Fval1Parser, Utf8 }));

/** @type {Map<string, *>} The parser class for each format. */
const PARSERS = new Map(/** @type {Array<[string, *]>} */ ([
  ['fval1', Fval1Parser], ['fvj1', Fvj1Parser], ['json', JsonParser],
  ['jsonc', JsoncParser]
]));

/**
 * Finds the format a command reads with, per its `--read-format` (FVAL1 if
 * none is given).
 *
 * @param {ReadonlyArray<string>} args The command's arguments.
 * @returns {?string} The format, or `null` for one this test does not cover
 *   (`string`).
 */
function formatOf(args) {
  const spec = args.find((a) => a.startsWith('--read-format='));

  if (spec === undefined) {
    return 'fval1';
  }

  const parts = spec.slice('--read-format='.length).split(':');

  if (parts.includes('string')) {
    return null;
  }

  return parts.find((p) => PARSERS.has(p)) ?? 'fval1';
}

/**
 * Collects the texts a command reads: stdin, `--read-from` files, and
 * `--read-value` texts. Leaves out inputs that are not valid UTF-8 (their
 * errors come from decoding, before any parser).
 *
 * @param {object} file The `CaseFile`.
 * @param {object} command The recognized `CommandLine`.
 * @returns {Array<string>} The texts.
 */
function textsOf(file, command) {
  const result = [];
  const add    = (bytes) => {
    if ((bytes !== undefined) && (Utf8.problemOf(bytes) === null)) {
      result.push(Utf8.decode(bytes));
    }
  };

  if (command.stdinFile !== null) {
    add(file.fileNamed(command.stdinFile)?.bytes);
  }

  for (const arg of command.args) {
    if (arg.startsWith('--read-from=')) {
      add(file.fileNamed(arg.slice('--read-from='.length))?.bytes);
    } else if (arg.startsWith('--read-value=')) {
      result.push(arg.slice('--read-value='.length));
    }
  }

  return result;
}

/**
 * Delivers text one character (UTF-16 code unit) at a time.
 *
 * @param {string} text The text.
 * @yields {string} Each character.
 */
function* oneAtATime(text) {
  for (let i = 0; i < text.length; i++) {
    yield text[i];
  }
}

/**
 * Reads text, collecting the values read and the syntax error, if any.
 *
 * @param {*} parser The parser class.
 * @param {string} text The text.
 * @param {boolean} stream Whether to read a series (else exactly one value).
 * @param {boolean} chunked Whether to deliver the text a character at a
 *   time.
 * @param {string} errors The `errors` read option.
 * @returns {{ values: Array<*>, error: ?FabrivalSyntaxError }} What was read.
 */
function read(parser, text, stream, chunked, errors) {
  const source = chunked ? oneAtATime(text) : text;
  const values = [];

  try {
    if (stream) {
      for (const value of parser.parseStream(source, null, { errors })) {
        values.push(value);
      }
    } else {
      values.push(parser.parseOne(source, null, { errors }));
    }
  } catch (e) {
    if (!(e instanceof FabrivalSyntaxError)) {
      throw e;
    }
    return { values, error: e };
  }

  return { values, error: null };
}

/**
 * Checks that two readings read equal values.
 *
 * @param {Array<*>} actual One reading's values.
 * @param {Array<*>} expected The other's.
 */
function expectSameValues(actual, expected) {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    expect(actual[i].equals(expected[i])).toBe(true);
  }
}

/**
 * Gets the cases: each distinct format and text the suite reads.
 *
 * @returns {Array<{ format: string, text: string }>} The cases.
 */
function casesOf() {
  const seen   = new Set();
  const result = [];

  for (const file of files) {
    for (const command of file.commands) {
      const recognized = CommandLine.recognize(command.text, file);
      const format     = recognized && formatOf(recognized.args);

      if (!format) {
        continue;
      }

      for (const text of textsOf(file, recognized)) {
        const key = `${format}\u0000${text}`;
        if (!seen.has(key)) {
          seen.add(key);
          result.push({ format, text });
        }
      }
    }
  }

  return result;
}

const CASES = casesOf();

describe('the `errors` read option, over the conformance inputs', () => {
  test('finds plenty of inputs, good and bad, in every format', () => {
    for (const format of PARSERS.keys()) {
      expect(CASES.filter((c) => c.format === format).length)
        .toBeGreaterThan(10);
    }
  });

  for (const stream of [false, true]) {
    const entry = stream ? 'parseStream()' : 'parseOne()';

    test(`minimal errors are the located ones less the location, with ${entry}`, () => {
      let errorCount = 0;

      for (const { format, text } of CASES) {
        const parser  = PARSERS.get(format);
        const located = read(parser, text, stream, false, 'located');
        const minimal = read(parser, text, stream, false, 'minimal');

        expectSameValues(minimal.values, located.values);

        if (located.error === null) {
          expect(minimal.error).toBeNull();
          continue;
        }

        const { line, column, message } = located.error;
        const prefix = `${line}:${column}: `;

        errorCount++;
        expect(message.startsWith(prefix)).toBe(true);
        expect(minimal.error?.message).toBe(message.slice(prefix.length));
        expect(minimal.error?.line).toBeNull();
        expect(minimal.error?.column).toBeNull();
        expect(minimal.error?.valueIndex).toBe(located.error.valueIndex);
        expect(located.error.valueIndex)
          .toBe(stream ? located.values.length : 0);
      }

      expect(errorCount).toBeGreaterThan(100);
    });

    test(`one character at a time reads the same as whole, with ${entry}`, () => {
      for (const { format, text } of CASES) {
        const parser = PARSERS.get(format);

        for (const errors of ['located', 'minimal']) {
          const whole   = read(parser, text, stream, false, errors);
          const chunked = read(parser, text, stream, true, errors);

          expectSameValues(chunked.values, whole.values);
          expect(chunked.error?.message).toBe(whole.error?.message);
          expect(chunked.error?.valueIndex).toBe(whole.error?.valueIndex);
        }
      }
    });
  }
});
