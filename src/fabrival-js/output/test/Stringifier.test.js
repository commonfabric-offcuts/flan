import { FabricBytes, FabricFloat, FabricInteger, FabricRecord, FabricString } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Stringifier } from '@this/output';
import { ValueParser } from '@this/parser';


describe('stringify()', () => {
  test.each`
    value                     | expected
    ${0}                      | ${'0.'}
    ${-0}                     | ${'-0.'}
    ${1}                      | ${'1.'}
    ${1.5}                    | ${'1.5'}
    ${1e21}                   | ${'1e+21'}
    ${1e-7}                   | ${'1e-7'}
    ${0.000001}               | ${'0.000001'}
    ${5e-324}                 | ${'5e-324'}
    ${Infinity}               | ${'infinity'}
    ${-Infinity}              | ${'-infinity'}
    ${NaN}                    | ${'nan'}
  `('renders float $value as $expected', ({ value, expected }) => {
    const float = new FabricFloat(value);
    expect(Stringifier.stringify(float, Stringifier.COMPACT)).toBe(expected);
    expect(Stringifier.stringify(float, Stringifier.SIMPLE_INDENTED))
      .toBe(expected);
  });

  test.each`
    value                     | expected
    ${123n}                   | ${'123'}
    ${-(2n ** 70n)}           | ${'-1180591620717411303424'}
  `('renders integer $value as $expected', ({ value, expected }) => {
    const integer = new FabricInteger(value);
    expect(Stringifier.stringify(integer, Stringifier.COMPACT)).toBe(expected);
    expect(Stringifier.stringify(integer, Stringifier.SIMPLE_INDENTED))
      .toBe(expected);
  });

  test('sorts record keys by code point, not UTF-16 unit', () => {
    // U+FF5E (fullwidth tilde) is one code unit; U+1F600 is a surrogate pair
    // whose first unit (0xD83D) sorts before 0xFF5E, though the code point
    // sorts after.
    const record = new FabricRecord([['\u{1f600}', new FabricInteger(1n)], ['～', new FabricInteger(2n)]]);
    expect(Stringifier.stringify(record, Stringifier.COMPACT)).toBe('{"～":2,"\u{1f600}":1}');
  });

  test('escapes exactly what the manual says', () => {
    const string = new FabricString('a"b\\c\nd\re\tf\u{0}g\u{7f}h\u{d800}i\u{e9}j\u{1f600}');
    expect(Stringifier.stringify(string)).toBe('"a\\"b\\\\c\\nd\\re\\tf\\u{0}g\\u{7f}h\\u{d800}i\u{e9}j\u{1f600}"');
  });

  test('lays out bytes 16 per line, spaced every 4', () => {
    const bytes = new FabricBytes(new Uint8Array(20).map((b_unused, i) => i));
    expect(Stringifier.stringify(bytes)).toBe('(: 0x\n  00010203 04050607 08090a0b 0c0d0e0f\n  10111213\n:)');
  });

  test('nests indentation through an instance', () => {
    const value = ValueParser.parseOne('(: Donut@2: { filled: false, coated: [1, (:0x:)] } :)');
    expect(Stringifier.stringify(value)).toBe(
      '(:\n  Donut@2: {\n    coated: [\n      1,\n      (:0x:)\n    ],\n    filled: false\n  }\n:)');
  });

  test('rejects an unknown format', () => {
    expect(() => Stringifier.stringify(new FabricInteger(1n), 'pretty')).toThrow(FabrivalArgumentError);
  });

  test('rejects a non-value', () => {
    expect(() => Stringifier.stringify(1n)).toThrow(FabrivalArgumentError);
    expect(() => Stringifier.stringify('x')).toThrow(FabrivalArgumentError);
  });
});
