/**
 * Tests of the tester's `QuotedOutput`, the comparer for `| quote` command
 * outputs. It lives here rather than beside the tester's own tests because it
 * needs the real parser, which only a product-tree test can reach.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { Utf8 } from '@this/util';
import { QuotedOutput } from 'fabrival-tester/conformance/QuotedOutput.js';

const quoted  = QuotedOutput.forLibrary({ Fval1Parser, Utf8 });
const bytes   = (text) => Utf8.encode(text);

describe('QuotedOutput', () => {
  test('reads one string value, however it is written or split', () => {
    expect(quoted.contentOf(bytes('"a\\e[0m"'))).toBe('a\x1b[0m');
    expect(quoted.contentOf(bytes('"a\\u{1b}[0m"\n'))).toBe('a\x1b[0m');
    expect(quoted.contentOf(bytes('"""\nab\\\ncd\\\n"""\n'))).toBe('abcd');
    expect(quoted.contentOf(bytes('"""\r\nab\\\r\ncd\r\n"""'))).toBe('abcd\n');
  });

  test('reads a multi-line string', () => {
    expect(quoted.contentOf(bytes('"""\na\\e[0m\n b\\\n"""\n')))
      .toBe('a\x1b[0m\n b');
  });

  test('reads back what `expectationLines()` writes', () => {
    const strings = [
      '', 'abc', 'a"b\\c', 'x'.repeat(200), 'a\n', '\n', '\n\n', 'a\nb',
      ' a\n  b \n', '"""\n', '""""\n  """x', '\\\n', 'a\\', 'a\r\n', '--\n',
      '-- no-newline\nx', '#\n$ fvi\nstderr:\n', '\ud800\n\u{1f600}',
      `${'\x1b[1;31mkey\x1b[0m: "\x1b[32mvalue\x1b[0m" '.repeat(20)}\n`,
      `${'"'.repeat(170)}\n`, `${' '.repeat(170)}\n   \n`, '\t\n\x7f\u{0}'
    ];

    for (const string of strings) {
      for (const max of [80, 12]) {
        const lines = QuotedOutput.expectationLines(string, max);

        expect(quoted.contentOf(bytes(`${lines.join('\n')}\n`))).toBe(string);
      }
    }
  });

  test('compares by content', () => {
    const same = quoted.compare(
      bytes('"""\nx\\e[31m1\\e[0m\\\n]\n"""'), bytes('"x\\u{1b}[31m1\\u{1b}[0m]\\n"\n'));

    expect(same.equal).toBe(true);
    expect(same.problem).toBeNull();
    expect(same.expected).toBe(same.actual);

    const different = quoted.compare(bytes('"a"'), bytes('"b"\n'));

    expect(different.equal).toBe(false);
    expect(different.problem).toBe('stdout differs as a string value');
    expect(different.expected).toBe('a');
    expect(different.actual).toBe('b');
  });

  test('throws for an expectation that is not one string value', () => {
    expect(() => quoted.contentOf(bytes('123'))).toThrow('Not a string value');
    expect(() => quoted.contentOf(bytes('"a" "b"'))).toThrow('Not a single value');
    expect(() => quoted.contentOf(bytes('"unterminated'))).toThrow('Not a single value');
    expect(() => quoted.compare(bytes('[1]'), bytes('"x"'))).toThrow('Not a string value');
  });

  test('reports actual output that is not a string value as a problem', () => {
    const result = quoted.compare(bytes('"a"'), bytes('oops'));

    expect(result.equal).toBe(false);
    expect(result.actual).toBeNull();
    expect(result.problem).toMatch(/^stdout does not read as one string value/);
  });
});
