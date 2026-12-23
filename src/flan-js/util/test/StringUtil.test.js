import { FlanRuntimeError } from '@this/error';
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
    string                 | expected
    ${'abc'}               | ${'abc'}
    ${'a"b\\c'}            | ${'a\\"b\\\\c'}
    ${'\n\r\t\x1b'}        | ${'\\n\\r\\t\\e'}
    ${'\x01'}              | ${'\\u{1}'}
    ${'\0\x7f'}            | ${'\\u{0,7f}'}
    ${'\x01\x02a\x03'}     | ${'\\u{1,2}a\\u{3}'}
    ${'\x01\n\x02'}        | ${'\\u{1}\\n\\u{2}'}
    ${'\x01\x85\x02'}      | ${'\\u{1}\x85\\u{2}'}
    ${'\x85'}              | ${'\x85'}
    ${'\ud800x'}           | ${'\\u{d800}x'}
    ${'\udc00\ud800'}      | ${'\\u{dc00,d800}'}
    ${'\x01\u{1f600}\x02'} | ${'\\u{1}\u{1f600}\\u{2}'}
    ${'\u{1f600}'}         | ${'\u{1f600}'}
    ${'\n\n\n'}            | ${'\\n\\n\\n'}
    ${'\n\n\t\t\n'}        | ${'\\n\\n\\t\\t\\n'}
    ${'\x01\n\n\x02\x02'}  | ${'\\u{1}\\n\\n\\u{2,2}'}
    ${'\x85\x85\n'}        | ${'\x85\x85\\n'}
    `('escapes `$string` as `$expected`', ({ string, expected }) => {
      expect(StringUtil.escapeContent(string)).toBe(expected);
    });

    test('separates the code points of an escape with `, ` when spaced', () => {
      expect(StringUtil.escapeContent('\x01\x02\x7f', true))
        .toBe('\\u{1, 2, 7f}');
      expect(StringUtil.escapeContent('\x01a', true)).toBe('\\u{1}a');
      expect(StringUtil.escapeContent('abc', true)).toBe('abc');
    });

    test('escapes a long run of one character, across slices, exactly', () => {
      // A run longer than a slice (2^20), with others around it.
      const count  = (2 ** 21) + 3;
      const string = `a${'\n'.repeat(count)}\x01b`;
      const result = StringUtil.escapeContent(string);

      expect(result.length).toBe(1 + (2 * count) + 5 + 1);
      expect(result).toBe(`a${'\\n'.repeat(count)}\\u{1}b`);
    });

    test('ends a slice of a long string before a run which the slice boundary would cut', () => {
      // The first slice boundary (2^20) falls inside a run of three.
      const string = 'x'.repeat((2 ** 20) - 1) + '\x01\x02\x03' + 'y'.repeat(2 ** 20);
      const want   = 'x'.repeat((2 ** 20) - 1) + '\\u{1,2,3}' + 'y'.repeat(2 ** 20);

      expect(StringUtil.escapeContent(string)).toBe(want);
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
          FlanRuntimeError.cannotWriteTooLong(10));
      });
    });

    test('throws a runtime error for a long string\'s escaped text as soon as it passes the limit', () => {
      const string = '\n'.repeat(2 ** 21);

      StringUtil._testing_withMaxLength(2 ** 20, () => {
        expect(() => StringUtil.escapeContent(string)).toThrow(
          FlanRuntimeError.cannotWriteTooLong(2 ** 20));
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
    ${'\0\x7f'}     | ${'\\u{0,7f}'}
    ${'\x01"\x02'}  | ${'\\u{1}"\\u{2}'}
    ${'\x85'}       | ${'\x85'}
    ${'"\ud800"'}   | ${'"\\u{d800}"'}
    ${'\u{1f600}'}  | ${'\u{1f600}'}
    `('escapes `$line` as `$expected`', ({ line, expected }) => {
      expect(StringUtil.escapeLine(line)).toBe(expected);
    });

    test('separates the code points of an escape with `, ` when spaced', () => {
      expect(StringUtil.escapeLine('"\x01\x02"', true)).toBe('"\\u{1, 2}"');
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
          FlanRuntimeError.cannotWriteTooLong(10));
      });
    });
  });

  describe('.isWellFormed()', () => {
    test.each`
      text                | expected
      ${''}               | ${true}
      ${'abc \u{1f600}'}  | ${true}
      ${'\uffff\ud7ff'}   | ${true}
      ${'\ud83d'}         | ${false}
      ${'a\ude00b'}       | ${false}
      ${'\ude00\ud83d'}   | ${false}
      ${'\ud83d\ud83d\ude00'} | ${false}
    `('is $expected for the text $#', ({ text, expected }) => {
      expect(StringUtil.isWellFormed(text)).toBe(expected);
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
          FlanRuntimeError.cannotWriteTooLong(10));
      });
    });
  });

  describe('.trim()', () => {
    test.each`
      string                      | expected
      ${''}                       | ${''}
      ${' \t\r\n '}               | ${''}
      ${'a b'}                    | ${'a b'}
      ${'  a b\n'}                | ${'a b'}
      ${'\ufeff\xa0a\u3000'}      | ${'a'}
      ${'\u200ba\x85'}            | ${'\u200ba\x85'}
    `('gets $expected given $string', ({ string, expected }) => {
      expect(StringUtil.trim(string)).toBe(expected);
    });

    test('takes 25 characters as whitespace', () => {
      const trimmed = Array.from({ length: 0x10000 },
        (_unused, i) => String.fromCharCode(i))
        .filter((c) => StringUtil.trim(c) === '');

      expect(trimmed).toHaveLength(25);
      expect(StringUtil.trim(trimmed.join(''))).toBe('');
    });
  });
});
