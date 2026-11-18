import { FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

describe('StringUtil', () => {
  describe('.MAX_LENGTH', () => {
    test('is the bound of V8 on a string', () => {
      expect(StringUtil.MAX_LENGTH).toBe(536870888);
    });

    test('is lowered while a `_testing_withMaxLength()` function runs, and restored after', () => {
      const result =
        StringUtil._testing_withMaxLength(10, () => StringUtil.MAX_LENGTH);

      expect(result).toBe(10);
      expect(StringUtil.MAX_LENGTH).toBe(536870888);
    });

    test('is restored when a `_testing_withMaxLength()` function throws', () => {
      expect(() => StringUtil._testing_withMaxLength(10, () => {
        throw new Error('boom');
      })).toThrow('boom');
      expect(StringUtil.MAX_LENGTH).toBe(536870888);
    });
  });

  describe('.escapeContent()', () => {
    test.each`
    string         | expected
    ${'abc'}       | ${'abc'}
    ${'a"b\\c'}    | ${'a\\"b\\\\c'}
    ${'\n\r\t\x1b'} | ${'\\n\\r\\t\\e'}
    ${'\0\x7f'}    | ${'\\u{0}\\u{7f}'}
    ${'\x85'}      | ${'\x85'}
    ${'\ud800x'}   | ${'\\u{d800}x'}
    ${'\u{1f600}'} | ${'\u{1f600}'}
    `('escapes `$string` as `$expected`', ({ string, expected }) => {
      expect(StringUtil.escapeContent(string)).toBe(expected);
    });

    test('escapes a string longer than a slice as it escapes a short one', () => {
      // Escapes throughout, and the first slice boundary (2^20) falls between
      // the halves of a pair.
      const unit   = 'a\n\u{1f600}\ud800"';
      const string = 'x' + unit.repeat(500000);
      const want   = 'x' + 'a\\n\u{1f600}\\u{d800}\\"'.repeat(500000);

      expect(string.length).toBeGreaterThan(2 ** 21);
      expect(string.charCodeAt((2 ** 20) - 1)).toBe(0xd83d);
      expect(StringUtil.escapeContent(string)).toBe(want);
    });

    test('throws a runtime error for an escaped text longer than the limit, as a value that cannot be written', () => {
      StringUtil._testing_withMaxLength(10, () => {
        expect(StringUtil.escapeContent('\n\n\n\n\n')).toBe('\\n\\n\\n\\n\\n');
        expect(() => StringUtil.escapeContent('\n\n\n\n\n\n')).toThrow(
          FabrivalRuntimeError.cannotWriteTooLong(10));
      });
    });

    test('throws a runtime error for a long string\'s escaped text as soon as it passes the limit', () => {
      const string = '\n'.repeat(2 ** 21);

      StringUtil._testing_withMaxLength(2 ** 20, () => {
        expect(() => StringUtil.escapeContent(string)).toThrow(
          FabrivalRuntimeError.cannotWriteTooLong(2 ** 20));
      });
    });
  });

  describe('.escapeLine()', () => {
    test.each`
    line            | expected
    ${'abc'}        | ${'abc'}
    ${'a"b""c"""'}  | ${'a"b""c"""'}
    ${'a\\b'}       | ${'a\\\\b'}
    ${'\r\t\x1b'}   | ${'\\r\\t\\e'}
    ${'\0\x7f'}     | ${'\\u{0}\\u{7f}'}
    ${'\x85'}       | ${'\x85'}
    ${'"\ud800"'}   | ${'"\\u{d800}"'}
    ${'\u{1f600}'}  | ${'\u{1f600}'}
    `('escapes `$line` as `$expected`', ({ line, expected }) => {
      expect(StringUtil.escapeLine(line)).toBe(expected);
    });

    test('escapes a line longer than a slice as it escapes a short one', () => {
      const unit = 'a"\t\u{1f600}\ud800';
      const line = 'x' + unit.repeat(500000);
      const want = 'x' + 'a"\\t\u{1f600}\\u{d800}'.repeat(500000);

      expect(line.length).toBeGreaterThan(2 ** 21);
      expect(StringUtil.escapeLine(line)).toBe(want);
    });

    test('throws a runtime error for an escaped text longer than the limit', () => {
      StringUtil._testing_withMaxLength(10, () => {
        expect(StringUtil.escapeLine('\t\t\t\t\t')).toBe('\\t\\t\\t\\t\\t');
        expect(() => StringUtil.escapeLine('\t\t\t\t\t\t')).toThrow(
          FabrivalRuntimeError.cannotWriteTooLong(10));
      });
    });
  });

  describe('.quoted()', () => {
    test('puts quotes around content', () => {
      expect(StringUtil.quoted('a\\n')).toBe('"a\\n"');
    });

    test('throws a runtime error for a quoted text longer than the limit', () => {
      StringUtil._testing_withMaxLength(10, () => {
        expect(StringUtil.quoted('aaaaaaaa')).toBe('"aaaaaaaa"');
        expect(() => StringUtil.quoted('aaaaaaaaa')).toThrow(
          FabrivalRuntimeError.cannotWriteTooLong(10));
      });
    });
  });
});
