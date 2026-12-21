import { StringEscapes } from '@this/text-syntax';

describe('content escapers', () => {
  test.each`
    string           | compact              | spaced
    ${'abc'}         | ${'abc'}             | ${'abc'}
    ${'a"b\\c'}      | ${'a\\"b\\\\c'}      | ${'a\\"b\\\\c'}
    ${'\n\r\t\x1b'}  | ${'\\n\\r\\t\\e'}    | ${'\\n\\r\\t\\e'}
    ${'\x01\x02\x7f'} | ${'\\u{1,2,7f}'}    | ${'\\u{1, 2, 7f}'}
    ${'\ud800x'}     | ${'\\u{d800}x'}      | ${'\\u{d800}x'}
    ${'\x85'}        | ${'\x85'}            | ${'\x85'}
  `('escapes $string', ({ string, compact, spaced }) => {
    expect(StringEscapes.CONTENT_ESCAPER(string)).toBe(compact);
    expect(StringEscapes.CONTENT_ESCAPER_SPACED(string)).toBe(spaced);
  });
});

describe('namedEscapeOf()', () => {
  test.each`
    char        | expected
    ${'"'}      | ${'\\"'}
    ${'\\'}     | ${'\\\\'}
    ${'\n'}     | ${'\\n'}
    ${'\r'}     | ${'\\r'}
    ${'\t'}     | ${'\\t'}
    ${'\x1b'}   | ${'\\e'}
    ${'\x00'}   | ${null}
    ${'a'}      | ${null}
  `('gives $expected for $char', ({ char, expected }) => {
    expect(StringEscapes.namedEscapeOf(char)).toBe(expected);
  });
});

describe('cook()', () => {
  test.each`
    text                     | cooked
    ${'abc'}                 | ${'abc'}
    ${'a\\nb\\tc\\rd\\ee'}    | ${'a\nb\tc\rd\x1be'}
    ${'\\\\ \\"'}             | ${'\\ "'}
    ${'\\u{41}\\u{1f600}'}     | ${'A\u{1f600}'}
    ${'\\u{41, 42 ,43}'}       | ${'ABC'}
    ${'\\u{d800}'}             | ${'\ud800'}
    ${'a\\\nb'}               | ${'ab'}
  `('cooks $text', ({ text, cooked }) => {
    expect(StringEscapes.cook(text)).toStrictEqual({ text: cooked });
  });

  test.each`
    text            | error
    ${'a\\q'}       | ${{ at: 1, kind: 'escape', char: 'q' }}
    ${'a\\$'}       | ${{ at: 1, kind: 'escape', char: '$' }}
    ${'\\\u{1f600}'} | ${{ at: 0, kind: 'escape', char: '\u{1f600}' }}
    ${'ab\\'}       | ${{ at: 2, kind: 'end' }}
    ${'\\u41'}      | ${{ at: 0, kind: 'brace' }}
    ${'\\u{}'}      | ${{ at: 0, kind: 'unicode' }}
    ${'\\u{ 41}'}   | ${{ at: 0, kind: 'unicode' }}
    ${'\\u{41,}'}   | ${{ at: 0, kind: 'unicode' }}
    ${'\\u{41'}     | ${{ at: 0, kind: 'unicode' }}
    ${'\\u{110000}'} | ${{ at: 0, kind: 'range', hex: '110000' }}
  `('rejects $text', ({ text, error }) => {
    expect(StringEscapes.cook(text)).toStrictEqual({ error });
  });
});

describe('line escapers', () => {
  test('leave a quote literal', () => {
    expect(StringEscapes.LINE_ESCAPER('a"b\\c\x01')).toBe('a"b\\\\c\\u{1}');
    expect(StringEscapes.LINE_ESCAPER_SPACED('\x01\x02')).toBe('\\u{1, 2}');
  });
});

describe('needsContentEscape() and needsLineEscape()', () => {
  test.each`
    string     | content  | line
    ${'abc'}   | ${false} | ${false}
    ${'a"b'}   | ${true}  | ${false}
    ${'a\\b'}  | ${true}  | ${true}
    ${'a\nb'}  | ${true}  | ${true}
    ${'\udc00'} | ${true} | ${true}
  `('$string', ({ string, content, line }) => {
    expect(StringEscapes.needsContentEscape(string)).toBe(content);
    expect(StringEscapes.needsLineEscape(string)).toBe(line);
  });
});

describe('isUnicodeEscaped()', () => {
  test.each`
    unit      | expected
    ${0x00}   | ${true}
    ${0x09}   | ${false}
    ${0x0a}   | ${false}
    ${0x1b}   | ${false}
    ${0x1f}   | ${true}
    ${0x20}   | ${false}
    ${0x7f}   | ${true}
    ${0x85}   | ${false}
    ${0xd800} | ${true}
    ${0xdfff} | ${true}
  `('$unit', ({ unit, expected }) => {
    expect(StringEscapes.isUnicodeEscaped(unit)).toBe(expected);
  });
});
