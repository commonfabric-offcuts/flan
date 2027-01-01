import { SourceText } from '#p/SourceText';

describe('SourceText', () => {
  test.each([
    ['of plain characters',             'abc'],
    ['beginning with a surrogate pair', '\u{1f600}ab'],
    ['ending with a surrogate pair',    'ab\u{1f600}'],
    ['of surrogate pairs',              '\u{1f600}'.repeat(9)],
    ['of every kind of character',      'a\u{1f600}\u{1f600}bcd\u00e9\u{1f600}e'.repeat(20)]
  ])('finds the position of each code point of a text %s', (label_unused, text) => {
    const source = new SourceText(text);
    const want   = [];

    for (let at = 0; at < text.length; /*empty*/) {
      want.push(at);
      at += /** @type {number} */ (text.codePointAt(at)) > 0xffff ? 2 : 1;
    }

    expect(want.map((at_unused, i) => source.positionOf(i)))
      .toStrictEqual(want);
    expect(want.map((at) => source.spanOf(at, text.length).start))
      .toStrictEqual(want.map((at_unused, i) => i));
    expect(source.positionOf(want.length)).toBe(text.length);
  });
});
