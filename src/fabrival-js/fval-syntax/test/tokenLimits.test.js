/**
 * Tests of tokens and integers past this implementation's limits, through
 * the readers built on the tokenizers here and through `CharStream`: a
 * token longer than a string can be, a `blob` or `hash` payload of too many
 * digits, and an integer of too many bits.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser } from '@this/codec-json';
import { FabricInt } from '@this/data-model';
import { CharStream } from '@this/lexer';
import { StringUtil } from '@this/util';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

describe('tokens and integers past this implementation\'s limits', () => {
  // We lower the limits, as no test can make strings or integers of the real
  // size; the checks are the same.
  const withMaxLength = (fn) => StringUtil._testing_withMaxLength(10, fn);
  const withMaxBits   = (fn) => FabricInt._testing_withMaxBits(8, fn);
  const TOKEN_TOO_LONG = 'Token too long: more than 10 UTF-16 code units.';
  const TOO_LARGE      = '`int` too large: more than 8 bits.';
  const writtenOf      =
    (value) => Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

  describe('a token longer than a string can be', () => {
    test.each`
    text                        | written
    ${'"aaaaaaaa"'}             | ${'"aaaaaaaa"'}
    ${'"\\n\\n\\n\\n"'} | ${'"\\n\\n\\n\\n"'}
    ${'@"aaaaaaa"'}             | ${'@aaaaaaa'}
    ${'0b11111111'}             | ${'255'}
    `('is not an error at the limit: `$text`', ({ text, written }) => {
      withMaxLength(() => {
        for (const source of [text, chunkySource(text)]) {
          expect(writtenOf(Fval1Parser.parseOne(source))).toBe(written);
        }
      });
    });

    test.each`
    text
    ${'"aaaaaaaaa"'}
    ${'"\\n\\n\\n\\n\\n"'}
    ${'"\\u{000000041}"'}
    ${'@"aaaaaaaa"'}
    ${'{"aaaaaaaaa": 1}'}
    ${'0b111111111'}
    ${'abcdefghijk'}
    `('is a syntax error, located at its start: `$text`', ({ text }) => {
      const at = text.startsWith('{') ? 2 : 1;

      withMaxLength(() => {
        for (const source of [text, chunkySource(text)]) {
          expect(() => Fval1Parser.parseOne(source, 'f'))
            .toThrow(`f:1:${at}: ${TOKEN_TOO_LONG}`);
        }
      });
    });

    test('is a syntax error in JSON and FVJ1', () => {
      withMaxLength(() => {
        expect(() => JsonParser.parseOne(chunkySource('\n "aaaaaaaaa"')))
          .toThrow(`2:2: ${TOKEN_TOO_LONG}`);
        expect(() => Fvj1Parser.parseOne(chunkySource('fvj1:["aaaaaaaaa"]')))
          .toThrow(`1:7: ${TOKEN_TOO_LONG}`);
      });
    });

    test('is a syntax error without a location with minimal errors', () => {
      withMaxLength(() => {
        const options = { errors: 'minimal' };

        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaaa"'), 'f', options))
          .toThrow(new RegExp(`^${TOKEN_TOO_LONG.replaceAll('.', '\\.')}$`));
      });
    });

    test('is a syntax error soon after it passes the limit, before the text ends', () => {
      function* endless() {
        yield '"';
        for (;;) {
          yield 'aaaa';
        }
      }

      withMaxLength(() => {
        expect(() => Fval1Parser.parseOne(endless())).toThrow(TOKEN_TOO_LONG);
      });
    });

    test('is unterminated if the text ends before it passes the limit', () => {
      withMaxLength(() => {
        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaa')))
          .toThrow('1:10: Unterminated string.');
        expect(() => Fval1Parser.parseOne(chunkySource('"aaaaaaaaaaaa')))
          .toThrow(`1:1: ${TOKEN_TOO_LONG}`);
      });
    });

    test('is a syntax error from the stream for any tokenizer', () => {
      withMaxLength(() => {
        const stream = new CharStream(chunkySource(' abcdefghijk'));

        stream.advance();
        stream.startToken();
        stream.skipRun(/[a-z]*/y);
        expect(() => stream.tokenText()).toThrow(`1:2: ${TOKEN_TOO_LONG}`);
      });
    });
  });

  test.each`
  text                                 | at
  ${'#0x [abab abab abab]'}           | ${16}
  ${'#base64 [AAAA AAAA AAAA]'}       | ${20}
  ${'#base64 [x: AAAA AAAA AAAA]'}    | ${23}
  `('a `blob` or `hash` value whose digits, taken together, are too long is a syntax error at the run that passes the limit: `$text`', ({ text, at }) => {
    withMaxLength(() => {
      expect(() => Fval1Parser.parseOne(text))
        .toThrow(`1:${at}: Payload too long: more than 10 digits.`);
      expect(Fval1Parser.parseOne(text.replace(/ [^ ]*\]$/, ']')))
        .toBeDefined();
    });
  });

  test.each`
  text                                          | at
  ${'#0x [1 2 3 4 5 6 7 8 9 a b]'}              | ${26}
  ${'#0x [1 2 3 4 5 6 7 8 9 a b c d e f]'}      | ${26}
  ${'#base64 [A A A A A A A A A A A A]'}        | ${30}
  ${'#base64 [x: A A A A A A A A A A A A A A]'} | ${33}
  `('a `blob` or `hash` value of many runs is a syntax error at the run that passes the limit, however many are read at once: `$text`', ({ text, at }) => {
    withMaxLength(() => {
      for (const source of [text, chunkySource(text)]) {
        expect(() => Fval1Parser.parseOne(source))
          .toThrow(`1:${at}: Payload too long: more than 10 digits.`);
      }
    });
  });

  test('a record whose text is too long to keep has a repeated key located at its start', () => {
    const text = '{a: 1, a: 2}';

    expect(() => Fval1Parser.parseOne(text)).toThrow('1:8: Duplicate key');
    withMaxLength(() => {
      expect(() => Fval1Parser.parseOne(text)).toThrow('1:1: Duplicate key');
    });
  });

  test.each`
  length
  ${3}
  ${255}
  ${256}
  ${(64 * 1024) + 10}
  `('reads a hex or binary literal of $length digits, short or long, and throws a syntax error for one with anything else among them', ({ length }) => {
    const hex     = '1' + 'f'.repeat(length - 1);
    const bin     = '1' + '0'.repeat(length - 1);
    const valueOf = (text) =>
      /** @type {FabricInt} */ (Fval1Parser.parseOne(text)).value;

    expect(valueOf(`0x${hex}`)).toBe(BigInt(`0x${hex}`));
    expect(valueOf(`-0X${hex.toUpperCase()}`)).toBe(-BigInt(`0x${hex}`));
    expect(valueOf(`0b${bin}`)).toBe(BigInt(`0b${bin}`));
    expect(valueOf(`0x${hex.slice(0, 2)}_${hex.slice(2)}`))
      .toBe(BigInt(`0x${hex}`));

    // Positions at the ends, the middle, and around 64 Ki digits in, where
    // a long literal's digits are split to be checked.
    const positions = [0, 1, length >> 1, length - 2, length - 1]
      .concat((length > (64 * 1024)) ? [(64 * 1024) - 1, 64 * 1024] : []);

    for (const at of positions) {
      for (const [prefix, digits, bad] of [['0x', hex, 'g'], ['0b', bin, '2']]) {
        const text = `${prefix}${digits.slice(0, at)}${bad}${digits.slice(at + 1)}`;

        expect(() => Fval1Parser.parseOne(text))
          .toThrow(`1:1: Invalid number: \`${text}\`.`);
      }
    }

    expect(() => Fval1Parser.parseOne(`0x${hex}_`))
      .toThrow(`1:1: Invalid number: \`0x${hex}_\`.`);
  });

  describe('an integer of more bits than an integer can have', () => {
    test.each`
    text                        | written
    ${'255'}                    | ${'255'}
    ${'-255'}                   | ${'-255'}
    ${'0xff'}                   | ${'255'}
    ${'-0xFF'}                  | ${'-255'}
    ${'0x000000000000000000ff'} | ${'255'}
    ${'0b1111_1111'}            | ${'255'}
    ${'2_5_5'}                  | ${'255'}
    `('is not an error at the limit: `$text`', ({ text, written }) => {
      withMaxBits(() => {
        expect(writtenOf(Fval1Parser.parseOne(text))).toBe(written);
      });
    });

    test.each`
    text                | at
    ${'256'}            | ${1}
    ${'-256'}           | ${1}
    ${'0x100'}          | ${1}
    ${'0x0000000000100'} | ${1}
    ${'0b1_0000_0000'}  | ${1}
    ${'99999999999'}    | ${1}
    ${'[1, 0x1ff]'}     | ${5}
    ${'#EpochNsec@1(-0x1_00)'} | ${14}
    `('is a syntax error, located at the literal: `$text`', ({ text, at }) => {
      withMaxBits(() => {
        expect(() => Fval1Parser.parseOne(text, 'f'))
          .toThrow(`f:1:${at}: ${TOO_LARGE}`);
      });
    });

    test('is a syntax error without a location with minimal errors', () => {
      withMaxBits(() => {
        expect(() => Fval1Parser.parseOne('0x100', 'f', { errors: 'minimal' }))
          .toThrow(new RegExp(`^${TOO_LARGE.replaceAll('.', '\\.')}$`));
      });
    });

    test.each`
    text                              | written
    ${'{ 99999999999: 1 }'}           | ${'{99999999999:1}'}
    ${'{ a: 1, 123456789012345: 2 }'} | ${'{123456789012345:2,a:1}'}
    ${'#x.y@1{ 99999999999: 1 }'}     | ${'#x.y@1{99999999999:1}'}
    `('is not converted as a record key, which is only its text: `$text`', ({ text, written }) => {
      // An unquoted key may be a whole number of any length, longer than an
      // `int` can be; only its text is used.
      withMaxBits(() => {
        expect(writtenOf(Fval1Parser.parseOne(text))).toBe(written);
      });
    });

    test.each`
    text                              | at
    ${'{ a: 99999999999 }'}           | ${6}
    ${'{ 99999999999: 99999999999 }'} | ${16}
    `('is still a syntax error as a record value: `$text`', ({ text, at }) => {
      withMaxBits(() => {
        expect(() => Fval1Parser.parseOne(text, 'f'))
          .toThrow(`f:1:${at}: ${TOO_LARGE}`);
      });
    });

    test.each`
    state    | written
    ${'AP8'} | ${'255'}
    ${'_wE'} | ${'-255'}
    ${'AQA'} | ${null}
    ${'_wA'} | ${null}
    ${'_v8'} | ${null}
    `('is a syntax error in an FVJ1 state past the limit: `$state`', ({ state, written }) => {
      const text = `fvj1:{"/BigInt@1":"${state}"}`;

      withMaxBits(() => {
        if (written === null) {
          expect(() => Fvj1Parser.parseOne(text))
            .toThrow(`1:19: ${TOO_LARGE}`);
        } else {
          expect(writtenOf(Fvj1Parser.parseOne(text))).toBe(written);
        }
      });
    });
  });
});
