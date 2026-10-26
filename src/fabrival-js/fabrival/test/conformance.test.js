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
const indented = (value) =>
  Stringifier.stringify(value, Stringifier.SIMPLE_INDENTED);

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
          const rows = file.accesses.map(
            (a) => [a.line, a.expr, a.expected, a.expectedError]);
          test.each(rows)('line %s: %s', (line_unused, expr, expected, expectedError) => {
            const value      = ValueParser.parseOne(file.value.text);
            const expression = Expression.parse(expr);
            const evaluate   = () => expression.evaluate(value);

            if (expected === null) {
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
          const rows = file.cases.map((c) => [c.line, c.text, c.expectedError]);
          test.each(rows)('line %s is rejected', (line_unused, text, expectedError) => {
            const parse = () => ValueParser.parseOne(text);

            expect(parse).toThrow(FabrivalSyntaxError);
            if (expectedError !== null) {
              expect(errorMessageOf(parse)).toBe(expectedError);
            }
          });
          break;
        }
        case 'conversion': {
          const rows = file.cases.map(
            (c) => [c.line, c.format, c.source, c.expected]);
          test.each(rows)('line %s converts to %s', (line_unused, format, source, expected) => {
            const value = ValueParser.parseOne(source);

            expect(Stringifier.stringify(value, format)).toBe(expected);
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
