/* global TextEncoder */

import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';
import { ValueParser } from '@this/parser';
import { Utf8, Utf8Problem } from '@this/util';


const bytes = (...values) => new Uint8Array(values);

describe('Utf8.decode()', () => {
  test.each`
    label                    | input                                          | expected
    ${'empty'}               | ${bytes()}                                     | ${''}
    ${'ASCII'}               | ${bytes(0x61, 0x62, 0x0a, 0x7f)}               | ${'ab\n\x7f'}
    ${'two-byte'}            | ${bytes(0xc3, 0xa9)}                           | ${'é'}
    ${'three-byte'}          | ${bytes(0xe2, 0x82, 0xac)}                     | ${'€'}
    ${'three-byte, high'}    | ${bytes(0xef, 0xbf, 0xbf)}                     | ${'￿'}
    ${'four-byte'}           | ${bytes(0xf0, 0x9f, 0x8e, 0x89)}               | ${'\u{1f389}'}
    ${'four-byte, maximum'}  | ${bytes(0xf4, 0x8f, 0xbf, 0xbf)}               | ${'\u{10ffff}'}
    ${'mixed'}               | ${bytes(0x61, 0xc3, 0xa9, 0xf0, 0x9f, 0x8e, 0x89, 0x62)} | ${'aé\u{1f389}b'}
    ${'byte order mark'}     | ${bytes(0xef, 0xbb, 0xbf, 0x31)}               | ${'﻿1'}
  `('decodes $label', ({ input, expected }) => {
    expect(Utf8.decode(input)).toBe(expected);
    expect(Utf8.problemOf(input)).toBeNull();
  });

  test('decodes a long text in one piece', () => {
    const text  = 'xé\u{1f389}'.repeat(5000);
    const input = new TextEncoder().encode(text);

    expect(Utf8.decode(input)).toBe(text);
  });

  test('rejects a non-array', () => {
    expect(() => Utf8.decode('abc')).toThrow(FabrivalArgumentError);
    expect(() => Utf8.problemOf([0x61])).toThrow(FabrivalArgumentError);
  });
});

describe('invalid UTF-8', () => {
  test.each`
    label                           | input                                   | offset | line | column
    ${'stray continuation byte'}    | ${bytes(0x61, 0x80)}                    | ${1}   | ${1} | ${2}
    ${'invalid lead byte'}          | ${bytes(0xff)}                          | ${0}   | ${1} | ${1}
    ${'overlong two-byte'}          | ${bytes(0xc0, 0x80)}                    | ${0}   | ${1} | ${1}
    ${'overlong three-byte'}        | ${bytes(0xe0, 0x80, 0x80)}              | ${0}   | ${1} | ${1}
    ${'overlong four-byte'}         | ${bytes(0xf0, 0x80, 0x80, 0x80)}        | ${0}   | ${1} | ${1}
    ${'surrogate code point'}       | ${bytes(0xed, 0xa0, 0x80)}              | ${0}   | ${1} | ${1}
    ${'past U+10FFFF'}              | ${bytes(0xf4, 0x90, 0x80, 0x80)}        | ${0}   | ${1} | ${1}
    ${'five-byte form'}             | ${bytes(0xf8, 0x88, 0x80, 0x80, 0x80)}  | ${0}   | ${1} | ${1}
    ${'truncated two-byte'}         | ${bytes(0x61, 0xc3)}                    | ${1}   | ${1} | ${2}
    ${'truncated four-byte'}        | ${bytes(0xf0, 0x9f, 0x8e)}              | ${0}   | ${1} | ${1}
    ${'bad continuation'}           | ${bytes(0xe2, 0x82, 0x41)}              | ${0}   | ${1} | ${1}
    ${'after a newline'}            | ${bytes(0x61, 0x0a, 0x62, 0x63, 0xff)}  | ${4}   | ${2} | ${3}
    ${'after an astral character'}  | ${bytes(0xf0, 0x9f, 0x8e, 0x89, 0x80)}  | ${4}   | ${1} | ${2}
    ${'after a two-byte character'} | ${bytes(0xc3, 0xa9, 0x0a, 0xc3)}        | ${3}   | ${2} | ${1}
  `('$label: byte $offset at $line:$column', ({ input, offset, line, column }) => {
    const problem = Utf8.problemOf(input);

    expect(problem).toBeInstanceOf(Utf8Problem);
    expect(problem?.offset).toBe(offset);
    expect(problem?.line).toBe(line);
    expect(problem?.column).toBe(column);
    expect(Object.isFrozen(problem)).toBe(true);

    expect(() => Utf8.decode(input)).toThrow(FabrivalSyntaxError);
    expect(() => Utf8.decode(input)).toThrow(
      `${line}:${column}: Invalid UTF-8 byte sequence at byte ${offset}.`);
    expect(() => Utf8.decode(input, 'in.txt')).toThrow(
      `in.txt:${line}:${column}: Invalid UTF-8 byte sequence at byte ${offset}.`);
  });

  test('the error carries its location as data', () => {
    let caught = null;

    try {
      Utf8.decode(bytes(0x0a, 0x0a, 0x61, 0x80), 'f');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalSyntaxError);
    expect(caught.path).toBe('f');
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(2);
  });
});

describe('Utf8Problem', () => {
  test('rejects a negative or non-integer part', () => {
    expect(() => new Utf8Problem(-1, 1, 1)).toThrow(FabrivalArgumentError);
    expect(() => new Utf8Problem(0, 1.5, 1)).toThrow(FabrivalArgumentError);
    expect(() => new Utf8Problem(0, 1, 'x')).toThrow(FabrivalArgumentError);
  });
});

describe('a byte order mark', () => {
  test('decodes to U+FEFF, which the value syntax then rejects', () => {
    const text = Utf8.decode(bytes(0xef, 0xbb, 0xbf, 0x31));

    expect(() => ValueParser.parseOne(text))
      .toThrow('1:1: Unexpected character: `\\u{feff}`.');
  });
});

describe('Utf8.encode()', () => {
  test.each`
    text                | expected
    ${''}               | ${[]}
    ${'a'}              | ${[0x61]}
    ${'\u0000'}         | ${[0x00]}
    ${'\u007f'}         | ${[0x7f]}
    ${'\u0080'}         | ${[0xc2, 0x80]}
    ${'é'}         | ${[0xc3, 0xa9]}
    ${'߿'}         | ${[0xdf, 0xbf]}
    ${'ࠀ'}         | ${[0xe0, 0xa0, 0x80]}
    ${'€'}         | ${[0xe2, 0x82, 0xac]}
    ${'￿'}         | ${[0xef, 0xbf, 0xbf]}
    ${'\u{10000}'}      | ${[0xf0, 0x90, 0x80, 0x80]}
    ${'\u{1f600}'}      | ${[0xf0, 0x9f, 0x98, 0x80]}
    ${'\u{10ffff}'}     | ${[0xf4, 0x8f, 0xbf, 0xbf]}
    ${'hé\u{1f600}'} | ${[0x68, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80]}
  `('encodes $text', ({ text, expected }) => {
    const got = Utf8.encode(text);

    expect(got).toBeInstanceOf(Uint8Array);
    expect([...got]).toStrictEqual(expected);
  });

  test('agrees with `TextEncoder` on well-formed text', () => {
    const text = 'The quick brown \u{1f98a} jumps over the lazy \u{1f415}: ¿é?';

    expect([...Utf8.encode(text)])
      .toStrictEqual([...new TextEncoder().encode(text)]);
  });

  test('encodes an unpaired surrogate as its own three bytes (WTF-8)', () => {
    expect([...Utf8.encode('\ud800')]).toStrictEqual([0xed, 0xa0, 0x80]);
    expect([...Utf8.encode('\udfff')]).toStrictEqual([0xed, 0xbf, 0xbf]);
    expect([...Utf8.encode('a\udc00b')]).toStrictEqual([0x61, 0xed, 0xb0, 0x80, 0x62]);
    expect([...Utf8.encode('􏿿')]).toStrictEqual([0xf4, 0x8f, 0xbf, 0xbf]);
  });

  test('rejects a non-string', () => {
    expect(() => Utf8.encode(bytes(0x61))).toThrow(FabrivalArgumentError);
  });
});
