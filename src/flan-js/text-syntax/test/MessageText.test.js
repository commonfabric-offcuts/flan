import { MessageText } from '@this/text-syntax';

describe('contentOf()', () => {
  test.each`
    string                    | expected
    ${''}                     | ${''}
    ${'abc'}                  | ${'abc'}
    ${'a b'}                  | ${'a b'}
    ${'é😀'}                  | ${'é😀'}
    ${'a"b\\c'}               | ${'a\\"b\\\\c'}
    ${'\n\r\t\x1b'}           | ${'\\n\\r\\t\\e'}
    ${'\x00\x01\x7f'}         | ${'\\u{0,1,7f}'}
    ${'\ud800x'}              | ${'\\u{d800}x'}
    ${'x\udc00'}              | ${'x\\u{dc00}'}
    ${'\x85\x9b'}             | ${'\\u{85,9b}'}
    ${'\xa0\xad'}             | ${'\\u{a0,ad}'}
    ${'\u2028\u2029'}         | ${'\\u{2028,2029}'}
    ${'\ufeff\ue000'}         | ${'\\u{feff,e000}'}
    ${'\u{f0000}'}            | ${'\\u{f0000}'}
    ${'\u3000'}               | ${'\\u{3000}'}
    ${'\x00\t\x01'}           | ${'\\u{0}\\t\\u{1}'}
    ${'\x1b\x9b31m'}          | ${'\\e\\u{9b}31m'}
    ${'a\ud800\t\u2028"'}     | ${'a\\u{d800}\\t\\u{2028}\\"'}
  `('shows $string as $expected', ({ string, expected }) => {
    expect(MessageText.contentOf(string)).toBe(expected);
  });
});

describe('listOf()', () => {
  test.each`
    strings                   | last     | expected
    ${['a']}                  | ${'and'} | ${'`a`'}
    ${['a', 'b']}             | ${'and'} | ${'`a` and `b`'}
    ${['a', 'b', 'c']}        | ${'or'}  | ${'`a`, `b`, or `c`'}
    ${['a b', '\t', '']}      | ${'and'} | ${'`a b`, `\\t`, and ``'}
  `('lists $strings with $last as $expected', ({ strings, last, expected }) => {
    expect(MessageText.listOf(strings, last)).toBe(expected);
  });
});

describe('visibleOf()', () => {
  test.each`
    text                      | expected
    ${''}                     | ${''}
    ${'"a\\nb"'}              | ${'"a\\nb"'}
    ${'é😀 x'}                | ${'é😀 x'}
    ${'\t'}                   | ${'\\u{9}'}
    ${'\x1b'}                 | ${'\\u{1b}'}
    ${'\x9b'}                 | ${'\\u{9b}'}
    ${'\ud800'}               | ${'\\u{d800}'}
    ${'"a\u2028\u2029b"'}     | ${'"a\\u{2028,2029}b"'}
    ${'"\ufeff" \xa0'}        | ${'"\\u{feff}" \\u{a0}'}
    ${'\u{e0001}'}            | ${'\\u{e0001}'}
  `('shows $text as $expected', ({ text, expected }) => {
    expect(MessageText.visibleOf(text)).toBe(expected);
  });
});

describe('intOrIt()', () => {
  test.each`
    value                  | expected
    ${0n}                  | ${'`0`'}
    ${-1n}                 | ${'`-1`'}
    ${(2n ** 64n) - 1n}    | ${'`18446744073709551615`'}
    ${-(2n ** 64n) + 1n}   | ${'`-18446744073709551615`'}
    ${2n ** 64n}           | ${'it'}
    ${-(2n ** 64n)}        | ${'it'}
    ${2n ** 100000n}       | ${'it'}
  `('gives $expected for an `int`', ({ value, expected }) => {
    expect(MessageText.intOrIt(value)).toBe(expected);
  });
});

describe('listOfShown()', () => {
  test.each`
    texts                    | expected
    ${['a']}                 | ${'`a`'}
    ${['a', '"b c"']}        | ${'`a` and `"b c"`'}
    ${['"\\n"', 'b', '...:']} | ${'`"\\n"`, `b`, and `...:`'}
  `('$texts', ({ texts, expected }) => {
    expect(MessageText.listOfShown(texts, 'and')).toBe(expected);
  });
});
