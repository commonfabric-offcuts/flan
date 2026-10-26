// Runs every conformance case through the library, in-process. This mirrors
// what `run-cli.js` checks through the CLI (see its header comment), minus
// the CLI itself.

import { ConformanceUtil } from 'fabrival-tester/conformance/ConformanceUtil.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';

import { FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { Expression } from '@this/expression';
import { Stringifier } from '@this/output';
import { ValueParser } from '@this/parser';


const files = ConformanceUtil.parseAll(CONFORMANCE_FILES);

const compact  = (value) => Stringifier.stringify(value, Stringifier.COMPACT);
const indented = (value) => Stringifier.stringify(value, Stringifier.SIMPLE_INDENTED);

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
            expect(() => ValueParser.parseOne(file.value.text)).not.toThrow();
          });
          test.each(file.accesses.map((a) => [a.line, a.expr, a.expected, a.expectedError]))('line %s: %s', (line_unused, expr, expected, expectedError) => {
            const value      = ValueParser.parseOne(file.value.text);
            const expression = Expression.parse(expr);

            if (expected === null) {
              expect(() => expression.evaluate(value)).toThrow(FabrivalRuntimeError);
              if (expectedError !== null) {
                expect(() => expression.evaluate(value)).toThrow(expectedError);
                expect(errorMessageOf(() => expression.evaluate(value))).toBe(expectedError);
              }
            } else {
              const result = expression.evaluate(value);
              const want   = ValueParser.parseOne(expected);
              expect(compact(result)).toBe(compact(want));
              expect(result.equals(want)).toBe(true);
            }
          });
          break;
        }
        case 'reject': {
          test.each(file.cases.map((c) => [c.line, c.text, c.expectedError]))('line %s is rejected', (line_unused, text, expectedError) => {
            expect(() => ValueParser.parseOne(text)).toThrow(FabrivalSyntaxError);
            if (expectedError !== null) {
              expect(errorMessageOf(() => ValueParser.parseOne(text))).toBe(expectedError);
            }
          });
          break;
        }
        case 'conversion': {
          test.each(file.cases.map((c) => [c.line, c.format, c.source, c.expected]))(
            'line %s converts to %s', (line_unused, format, source, expected) => {
              expect(Stringifier.stringify(ValueParser.parseOne(source), format)).toBe(expected);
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
