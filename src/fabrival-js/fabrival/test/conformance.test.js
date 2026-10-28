/**
 * Runs every conformance case through the library, in-process. This mirrors
 * what `run-cli.js` checks through the CLI (see its header comment), minus
 * the CLI itself.
 */

import { Fvj1Parser, Fvj1Stringifier } from '@this/codec-fvj1';
import { FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { Expression } from '@this/expression';
import { Fabrival } from '@this/fabrival';
import { Stringifier } from '@this/output';
import { ValueParser } from '@this/parser';
import { ConformanceUtil } from 'fabrival-tester/conformance/ConformanceUtil.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';

const files = ConformanceUtil.parseAll(CONFORMANCE_FILES);

const compact  = (value) => Stringifier.stringify(value, Stringifier.COMPACT);
const indented = (value) =>
  Stringifier.stringify(value, Stringifier.SIMPLE_INDENTED);

/**
 * Parses a text in the given read format.
 *
 * @param {string} readFormat The read format.
 * @param {string} text The text.
 * @returns {object} The value.
 */
function parseIn(readFormat, text) {
  return (readFormat === 'fvj1')
    ? Fvj1Parser.parseOne(text)
    : ValueParser.parseOne(text);
}

/**
 * Writes a value in the given write format.
 *
 * @param {string} format The write format.
 * @param {object} value The value.
 * @returns {string} The text.
 */
function writeIn(format, value) {
  return (format === 'fvj1')
    ? Fvj1Stringifier.stringify(value)
    : Stringifier.stringify(value, format);
}

/**
 * Runs a function which is expected to throw, and returns the message of what
 * it threw (or `null` if it did not throw).
 *
 * @param {Function} fn The function.
 * @returns {?string} The message.
 */
function errorMessageOf(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e.message;
  }
}

beforeAll(() => {
  Fabrival.init();
});

describe('conformance suite', () => {
  test('has files of every kind', () => {
    const kinds = new Set(files.map((f) => f.kind));
    expect([...kinds].sort()).toStrictEqual(['access', 'conversion', 'reject', 'round-trip']);
  });

  for (const file of files) {
    describe(file.path, () => {
      switch (file.kind) {
        case 'round-trip': {
          test.each(file.cases.map((c) => [c.line, c.text]))('line %s round-trips', (line_unused, text) => {
            const value       = ValueParser.parseOne(text);
            const compactText = compact(value);
            const reparsed    = ValueParser.parseOne(compactText);

            expect(indented(value)).toBe(text);
            expect(indented(reparsed)).toBe(text);
            expect(compact(reparsed)).toBe(compactText);
            expect(value.equals(reparsed)).toBe(true);
          });
          break;
        }

        case 'access': {
          test('value parses', () => {
            expect(() => parseIn(file.readFormat, file.value.text))
              .not.toThrow();
          });
          const rows = file.accesses.map(
            (a) => [
              a.line, a.expr, a.expected, a.expectedFvj1, a.expectedError
            ]);
          test.each(rows)('line %s: %s', (
              line_unused, expr, expected, expectedFvj1, expectedError) => {
            const value      = parseIn(file.readFormat, file.value.text);
            const expression = Expression.parse(expr);
            const evaluate   = () => expression.evaluate(value);

            if (expectedFvj1 !== null) {
              expect(Fvj1Stringifier.stringify(evaluate())).toBe(expectedFvj1);
            } else if (expected === null) {
              expect(evaluate).toThrow(FabrivalRuntimeError);
              if (expectedError !== null) {
                expect(evaluate).toThrow(expectedError);
                expect(errorMessageOf(evaluate)).toBe(expectedError);
              }
            } else {
              const result = evaluate();
              const want   = ValueParser.parseOne(expected);
              expect(compact(result)).toBe(compact(want));
              expect(result.equals(want)).toBe(true);
            }
          });
          break;
        }

        case 'reject': {
          const rows = file.cases.map(
            (c) => [c.line, c.text, c.readFormat, c.expectedError]);
          test.each(rows)('line %s is rejected', (line_unused, text, readFormat, expectedError) => {
            const parse = () => parseIn(readFormat, text);

            expect(parse).toThrow(FabrivalSyntaxError);
            if (expectedError !== null) {
              expect(errorMessageOf(parse)).toBe(expectedError);
            }
          });
          break;
        }

        case 'conversion': {
          const rows = file.cases.map(
            (c) => [c.line, c.format, c.source, c.readFormat, c.expected]);
          test.each(rows)('line %s converts to %s', (line_unused, format, source, readFormat, expected) => {
            const value = parseIn(readFormat, source);

            expect(writeIn(format, value)).toBe(expected);
          });
          break;
        }

        default: {
          throw new Error(`Unknown case kind: ${file.kind}`);
        }
      }
    });
  }
});
