import { FabrivalArgumentError } from '@this/error';
import { TextCell, TextWidth } from '@this/text-width';

describe('TextWidth', () => {
  test.each`
    name                            | text                                      | width
    ${'ASCII'}                      | ${'a'}                                    | ${1}
    ${'CJK'}                        | ${'字'}                                   | ${2}
    ${'fullwidth form'}             | ${'Ａ'}                                   | ${2}
    ${'halfwidth katakana'}         | ${'ｱ'}                                    | ${1}
    ${'halfwidth with dakuten'}     | ${'ｶﾞ'}                         | ${2}
    ${'combining mark alone'}       | ${'́'}                               | ${0}
    ${'base with combining mark'}   | ${'é'}                              | ${1}
    ${'variation selector alone'}   | ${'️'}                               | ${0}
    ${'emoji'}                      | ${'\u{1F600}'}                            | ${2}
    ${'emoji ZWJ family'}           | ${'\u{1F468}‍\u{1F469}‍\u{1F467}'} | ${2}
    ${'flag'}                       | ${'\u{1F1FA}\u{1F1F8}'}                   | ${2}
    ${'skin tone modifier'}         | ${'\u{1F44D}\u{1F3FD}'}                   | ${2}
    ${'text-presentation heart'}    | ${'❤'}                               | ${1}
    ${'emoji-presentation heart'}   | ${'❤️'}                         | ${2}
    ${'keycap'}                     | ${'1️⃣'}                        | ${2}
    ${'Hangul syllable'}            | ${'한'}                               | ${2}
    ${'ambiguous'}                  | ${'⛣'}                               | ${1}
    ${'zero-width space'}           | ${'​'}                               | ${0}
    ${'zero-width joiner alone'}    | ${'‍'}                               | ${0}
    ${'tab'}                        | ${'\t'}                                   | ${0}
    ${'NUL'}                        | ${'\u0000'}                               | ${0}
    ${'DEL'}                        | ${'\u007f'}                               | ${0}
  `('measures one cell: $name', ({ text, width }) => {
    const cells = TextWidth.cells(text);

    expect(cells).toHaveLength(1);
    expect(cells[0]).toBeInstanceOf(TextCell);
    expect(cells[0].text).toBe(text);
    expect(cells[0].width).toBe(width);
    expect(TextWidth.of(text)).toBe(width);
  });

  test('sums cells and keeps them in order', () => {
    const cells = TextWidth.cells('a字é\u{1F1FA}\u{1F1F8}');

    expect(cells.map((c) => c.text))
      .toStrictEqual(['a', '字', 'é', '\u{1F1FA}\u{1F1F8}']);
    expect(cells.map((c) => c.width)).toStrictEqual([1, 2, 1, 2]);
    expect(TextWidth.of('a字é\u{1F1FA}\u{1F1F8}')).toBe(6);
    expect(TextWidth.of('')).toBe(0);
    expect(TextWidth.cells('')).toStrictEqual([]);
  });

  test('checks its arguments', () => {
    expect(() => TextWidth.of(1)).toThrow(FabrivalArgumentError);
    expect(() => TextWidth.cells(null)).toThrow(FabrivalArgumentError);
    expect(() => new TextCell('', 1)).toThrow(FabrivalArgumentError);
    expect(() => new TextCell('a', 3)).toThrow(FabrivalArgumentError);
  });
});
