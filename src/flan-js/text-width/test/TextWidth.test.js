import { FlanArgError } from '@this/error';
import { FlanText } from '@this/text-syntax';
import { TextCell, TextWidth } from '@this/text-width';

import { ClusterWalker } from '#p/ClusterWalker';
import { ClusterWidth } from '#p/ClusterWidth';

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
    ${'CAN'}                        | ${'\u0018'}                               | ${0}
    ${'SUB'}                        | ${'\u001a'}                               | ${1}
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

  test.each`
    name                         | before           | after         | width
    ${'alone'}                   | ${''}            | ${''}         | ${0}
    ${'between letters'}         | ${'a'}           | ${'b'}        | ${2}
    ${'after a lead surrogate'}  | ${'a\ud83d'}     | ${'b'}        | ${2}
    ${'before a trail one'}      | ${'a'}           | ${'\ude00b'}  | ${2}
    ${'before a mark'}           | ${'a'}           | ${'\u0301b'}  | ${2}
    ${'in a control string'}     | ${'a\x1b]0;x'}   | ${'y\x07b'}   | ${2}
    ${'beside a surrogate pair'} | ${'\u{1f600}'}   | ${'\u{1f600}'} | ${4}
  `('measures a split surrogate pair as two of no width: $name', ({ before, after, width }) => {
    const text  = [before, '\ud83d', '\ude00', after]
      .reduce((a, b) => FlanText.join(a, b));
    const cells = TextWidth.cells(text);

    expect(TextWidth.of(text)).toBe(width);
    expect(cells.reduce((sum, cell) => sum + cell.width, 0)).toBe(width);
    expect(cells.map((cell) => cell.text).reduce((a, b) => FlanText.join(a, b)))
      .toBe(text);
  });

  test('checks its arguments', () => {
    // @ts-expect-error: a number for a string, on purpose
    expect(() => TextWidth.of(1)).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => TextWidth.cells(null)).toThrow(FlanArgError);
    expect(() => new TextCell('', 1)).toThrow(FlanArgError);
    expect(() => new TextCell('a', 3)).toThrow(FlanArgError);
  });
});

describe('escape sequences', () => {
  const ESC = '\u{1b}';
  const BEL = '\u{7}';
  const CAN = '\u{18}';
  const SUB = '\u{1a}';
  const ST  = `${ESC}\\`;

  test.each`
    text                              | width | cells
    ${`${ESC}[31mab${ESC}[0m`}        | ${2}  | ${[`${ESC}[31m`, 'a', 'b', `${ESC}[0m`]}
    ${`${ESC}[?25l`}                  | ${0}  | ${[`${ESC}[?25l`]}
    ${`${ESC}[1 q`}                   | ${0}  | ${[`${ESC}[1 q`]}
    ${`${ESC}[12;3`}                  | ${5}  | ${[ESC, '[', '1', '2', ';', '3']}
    ${`${ESC}Mx`}                     | ${1}  | ${[`${ESC}M`, 'x']}
    ${`x${ST}`}                       | ${1}  | ${['x', ST]}
    ${`a${ESC}`}                      | ${1}  | ${['a', ESC]}
    ${`${ESC}7x`}                     | ${1}  | ${[`${ESC}7`, 'x']}
    ${`${ESC}]0;title${BEL}x`}        | ${1}  | ${[`${ESC}]0;title${BEL}`, 'x']}
    ${`${ESC}]0;title${ST}x`}         | ${1}  | ${[`${ESC}]0;title${ST}`, 'x']}
    ${`${ESC}Pq${ST}x`}               | ${1}  | ${[`${ESC}Pq${ST}`, 'x']}
    ${`${ESC}]${BEL}`}                | ${0}  | ${[`${ESC}]${BEL}`]}
    ${`${ESC}]${ST}x`}                | ${1}  | ${[`${ESC}]${ST}`, 'x']}
    ${`${ESC}_${ST}x`}                | ${1}  | ${[`${ESC}_${ST}`, 'x']}
    ${`${ESC}]a${ST}b${BEL}`}         | ${1}  | ${[`${ESC}]a${ST}`, 'b', BEL]}
    ${`${ESC}]a${BEL}b${ST}`}         | ${1}  | ${[`${ESC}]a${BEL}`, 'b', ST]}
    ${`${ESC}Pa${BEL}b${ST}x`}        | ${1}  | ${[`${ESC}Pa${BEL}b${ST}`, 'x']}
    ${`${ESC}Pq${BEL}x`}              | ${0}  | ${[`${ESC}Pq${BEL}x`]}
    ${`${ESC}Xa${BEL}b`}              | ${0}  | ${[`${ESC}Xa${BEL}b`]}
    ${`${ESC}^a${BEL}b`}              | ${0}  | ${[`${ESC}^a${BEL}b`]}
    ${`${ESC}_a${BEL}b`}              | ${0}  | ${[`${ESC}_a${BEL}b`]}
    ${`${ESC}]0;never ends`}          | ${0}  | ${[`${ESC}]0;never ends`]}
    ${`ab${ESC}]c`}                   | ${2}  | ${['a', 'b', `${ESC}]c`]}
    ${`${ESC}]`}                      | ${0}  | ${[`${ESC}]`]}
    ${`${ESC}]${ESC}]${ESC}]`}        | ${0}  | ${[`${ESC}]`, `${ESC}]`, `${ESC}]`]}
    ${`${ESC}]a${ESC}`}               | ${0}  | ${[`${ESC}]a`, ESC]}
    ${`${ESC}]a${ESC}[mb${BEL}x`}     | ${2}  | ${[`${ESC}]a`, `${ESC}[m`, 'b', BEL, 'x']}
    ${`${ESC}]a${ESC}[1`}             | ${2}  | ${[`${ESC}]a`, ESC, '[', '1']}
    ${`${ESC}]a${ESC}Mx`}             | ${1}  | ${[`${ESC}]a`, `${ESC}M`, 'x']}
    ${`${ESC}]a${ESC}7x`}             | ${1}  | ${[`${ESC}]a`, `${ESC}7`, 'x']}
    ${`${ESC}]a${ESC}${ST}x`}         | ${1}  | ${[`${ESC}]a`, ESC, ST, 'x']}
    ${`${ESC}]a${ESC}]b${BEL}x`}      | ${1}  | ${[`${ESC}]a`, `${ESC}]b${BEL}`, 'x']}
    ${`${ESC}]a${ESC}]b${ST}x`}       | ${1}  | ${[`${ESC}]a`, `${ESC}]b${ST}`, 'x']}
    ${`${ESC}_a${ESC}Xb${ST}x`}       | ${1}  | ${[`${ESC}_a`, `${ESC}Xb${ST}`, 'x']}
    ${`${ESC}Xa${ESC}]b${BEL}`}       | ${0}  | ${[`${ESC}Xa`, `${ESC}]b${BEL}`]}
    ${`${ESC}]a${CAN}b`}              | ${1}  | ${[`${ESC}]a`, CAN, 'b']}
    ${`${ESC}]a${SUB}b`}              | ${2}  | ${[`${ESC}]a`, SUB, 'b']}
    ${`${ESC}Pa${CAN}b`}              | ${1}  | ${[`${ESC}Pa`, CAN, 'b']}
    ${`${ESC}Pa${SUB}b`}              | ${2}  | ${[`${ESC}Pa`, SUB, 'b']}
    ${`${ESC}]${CAN}`}                | ${0}  | ${[`${ESC}]`, CAN]}
    ${`${ESC}]${SUB}`}                | ${1}  | ${[`${ESC}]`, SUB]}
    ${`${ESC}^a${SUB}${BEL}b`}        | ${2}  | ${[`${ESC}^a`, SUB, BEL, 'b']}
    ${`a${SUB}b`}                     | ${3}  | ${['a', SUB, 'b']}
    ${`${SUB}a`}                      | ${2}  | ${[SUB, 'a']}
    ${`a${SUB}`}                      | ${2}  | ${['a', SUB]}
    ${`${SUB}${SUB}${SUB}`}           | ${3}  | ${[SUB, SUB, SUB]}
    ${`${SUB}\u{301}`}                | ${1}  | ${[SUB, '\u{301}']}
    ${`a${CAN}b`}                     | ${2}  | ${['a', CAN, 'b']}
    ${`${CAN}a`}                      | ${1}  | ${[CAN, 'a']}
    ${`a${CAN}`}                      | ${1}  | ${['a', CAN]}
    ${`${CAN}${CAN}${CAN}`}           | ${0}  | ${[CAN, CAN, CAN]}
    ${`${ESC}]a\nb\t${BEL}x`}         | ${1}  | ${[`${ESC}]a\nb\t${BEL}`, 'x']}
    ${`${ESC}Pa\r\u{0}b${ST}x`}       | ${1}  | ${[`${ESC}Pa\r\u{0}b${ST}`, 'x']}
    ${`${ESC}]a\u{9c}b`}              | ${0}  | ${[`${ESC}]a\u{9c}b`]}
    ${`${ESC}]字${BEL}字`}            | ${2}  | ${[`${ESC}]字${BEL}`, '字']}
  `('measures $text', ({ text, width, cells }) => {
    expect(TextWidth.of(text)).toBe(width);
    expect(TextWidth.cells(text).map((c) => c.text)).toStrictEqual(cells);
  });

  // The examples the ruling on control strings gave, as a terminal shows
  // them.
  test.each`
    text                                   | width
    ${`${ESC}]0;abc${ESC}[1mdef${BEL}x`}   | ${4}
    ${`${ESC}]0;never ends`}               | ${0}
    ${`${ESC}]8;;http://x link${ESC}[0m`}  | ${0}
    ${`${ESC}Pabc${BEL}def`}               | ${0}
    ${`${ESC}]0;abc${ESC}]0;t${BEL}x`}     | ${1}
  `('measures $text as a terminal shows it', ({ text, width }) => {
    expect(TextWidth.of(text)).toBe(width);
  });

  // What terminfo's `xterm-256color` entry has `tput` emit for everyday
  // capabilities, verbatim: `sgr0`, `smacs` and `rmacs`, `sc` and `rc`,
  // `smkx` and `rmkx`, `rs1`, and `is2` (which `rs2` equals); then text
  // around them.
  test.each`
    text                                           | width | cells
    ${`${ESC}(B${ESC}[m`}                          | ${0}  | ${[`${ESC}(B`, `${ESC}[m`]}
    ${`${ESC}(0`}                                  | ${0}  | ${[`${ESC}(0`]}
    ${`${ESC}(B`}                                  | ${0}  | ${[`${ESC}(B`]}
    ${`${ESC}7`}                                   | ${0}  | ${[`${ESC}7`]}
    ${`${ESC}8`}                                   | ${0}  | ${[`${ESC}8`]}
    ${`${ESC}[?1h${ESC}=`}                         | ${0}  | ${[`${ESC}[?1h`, `${ESC}=`]}
    ${`${ESC}[?1l${ESC}>`}                         | ${0}  | ${[`${ESC}[?1l`, `${ESC}>`]}
    ${`${ESC}c`}                                   | ${0}  | ${[`${ESC}c`]}
    ${`${ESC}[!p${ESC}[?3;4l${ESC}[4l${ESC}>`}     | ${0}  | ${[`${ESC}[!p`, `${ESC}[?3;4l`, `${ESC}[4l`, `${ESC}>`]}
    ${`${ESC}[1mbold${ESC}(B${ESC}[m.`}            | ${5}  | ${[`${ESC}[1m`, 'b', 'o', 'l', 'd', `${ESC}(B`, `${ESC}[m`, '.']}
    ${`${ESC}(0qq${ESC}(Bx`}                       | ${3}  | ${[`${ESC}(0`, 'q', 'q', `${ESC}(B`, 'x']}
    ${`a${ESC}7bc${ESC}8d`}                        | ${4}  | ${['a', `${ESC}7`, 'b', 'c', `${ESC}8`, 'd']}
  `('measures terminfo output $text', ({ text, width, cells }) => {
    expect(TextWidth.of(text)).toBe(width);
    expect(TextWidth.cells(text).map((c) => c.text)).toStrictEqual(cells);
  });

  // `ESC` with a final byte, and `ESC` with intermediate bytes and a final
  // byte, at each end of each range, and how such a sequence ends early.
  const DEL = '\u{7f}';
  test.each`
    text                                | width | cells
    ${`${ESC}0x`}                       | ${1}  | ${[`${ESC}0`, 'x']}
    ${`${ESC}?x`}                       | ${1}  | ${[`${ESC}?`, 'x']}
    ${`${ESC}=x`}                       | ${1}  | ${[`${ESC}=`, 'x']}
    ${`${ESC}@x`}                       | ${1}  | ${[`${ESC}@`, 'x']}
    ${`${ESC}\`x`}                      | ${1}  | ${[`${ESC}\``, 'x']}
    ${`${ESC}~x`}                       | ${1}  | ${[`${ESC}~`, 'x']}
    ${`${ESC}${DEL}x`}                  | ${1}  | ${[ESC, DEL, 'x']}
    ${`${ESC}${DEL}7`}                  | ${1}  | ${[ESC, DEL, '7']}
    ${`${ESC}\n7`}                      | ${1}  | ${[ESC, '\n', '7']}
    ${`${ESC}${CAN}7`}                  | ${1}  | ${[ESC, CAN, '7']}
    ${`${ESC}${SUB}7`}                  | ${2}  | ${[ESC, SUB, '7']}
    ${`${ESC} Fx`}                      | ${1}  | ${[`${ESC} F`, 'x']}
    ${`${ESC}#8x`}                      | ${1}  | ${[`${ESC}#8`, 'x']}
    ${`${ESC}%Gx`}                      | ${1}  | ${[`${ESC}%G`, 'x']}
    ${`${ESC}-Ax`}                      | ${1}  | ${[`${ESC}-A`, 'x']}
    ${`${ESC}/~x`}                      | ${1}  | ${[`${ESC}/~`, 'x']}
    ${`${ESC}(%5x`}                     | ${1}  | ${[`${ESC}(%5`, 'x']}
    ${`${ESC}!!!0x`}                    | ${1}  | ${[`${ESC}!!!0`, 'x']}
    ${`${ESC}([31m`}                    | ${3}  | ${[`${ESC}([`, '3', '1', 'm']}
    ${`${ESC}(]x${BEL}`}                | ${1}  | ${[`${ESC}(]`, 'x', BEL]}
    ${`${ESC}(`}                        | ${0}  | ${[`${ESC}(`]}
    ${`ab${ESC}(%`}                     | ${2}  | ${['a', 'b', `${ESC}(%`]}
    ${`${ESC}(\n`}                      | ${0}  | ${[`${ESC}(\n`]}
    ${`${ESC}(${ESC}[mx`}               | ${1}  | ${[`${ESC}(`, `${ESC}[m`, 'x']}
    ${`${ESC}(${ESC}(Bx`}               | ${1}  | ${[`${ESC}(`, `${ESC}(B`, 'x']}
    ${`${ESC}(${ESC}`}                  | ${0}  | ${[`${ESC}(`, ESC]}
    ${`${ESC}(${ESC}]0;t${BEL}x`}       | ${1}  | ${[`${ESC}(`, `${ESC}]0;t${BEL}`, 'x']}
    ${`${ESC}(${CAN}Bx`}                | ${2}  | ${[`${ESC}(`, CAN, 'B', 'x']}
    ${`${ESC}(${SUB}Bx`}                | ${3}  | ${[`${ESC}(`, SUB, 'B', 'x']}
    ${`${ESC}(\nBx`}                    | ${1}  | ${[`${ESC}(\nB`, 'x']}
    ${`${ESC}(\t\u{0}${BEL}\rBx`}       | ${1}  | ${[`${ESC}(\t\u{0}${BEL}\rB`, 'x']}
    ${`${ESC}(${DEL}Bx`}                | ${1}  | ${[`${ESC}(${DEL}B`, 'x']}
    ${`${ESC}(\u{85}Bx`}                | ${1}  | ${[`${ESC}(\u{85}B`, 'x']}
    ${`${ESC}(\u{9c}Bx`}                | ${1}  | ${[`${ESC}(\u{9c}B`, 'x']}
    ${`${ESC}(\u{a0}Bx`}                | ${1}  | ${[`${ESC}(\u{a0}B`, 'x']}
    ${`${ESC}(\u{af}Bx`}                | ${1}  | ${[`${ESC}(\u{af}B`, 'x']}
    ${`${ESC}(\u{b0}x`}                 | ${1}  | ${[`${ESC}(\u{b0}`, 'x']}
    ${`${ESC}(éx`}                      | ${1}  | ${[`${ESC}(é`, 'x']}
    ${`${ESC}(\u{fe}x`}                 | ${1}  | ${[`${ESC}(\u{fe}`, 'x']}
    ${`${ESC}(\u{ff}Bx`}                | ${1}  | ${[`${ESC}(\u{ff}B`, 'x']}
    ${`${ESC}(\u{100}x`}                | ${1}  | ${[`${ESC}(\u{100}`, 'x']}
    ${`${ESC}(字x`}                     | ${1}  | ${[`${ESC}(字`, 'x']}
    ${`${ESC}(\u{1F600}x`}              | ${1}  | ${[`${ESC}(\u{1F600}`, 'x']}
    ${`${ESC}(\u{d800}x`}               | ${1}  | ${[`${ESC}(\u{d800}`, 'x']}
    ${`${ESC}(\u{301}x`}                | ${1}  | ${[`${ESC}(\u{301}`, 'x']}
    ${`${ESC}(e\u{301}`}                | ${0}  | ${[`${ESC}(e`, '\u{301}']}
  `('measures $text', ({ text, width, cells }) => {
    expect(TextWidth.of(text)).toBe(width);
    expect(TextWidth.cells(text).map((c) => c.text)).toStrictEqual(cells);
  });

  test('reports a recognized sequence as a zero-width cell', () => {
    const [cell] = TextWidth.cells(`${ESC}]0;title`);

    expect(cell.width).toBe(0);
    expect(cell.text).toBe(`${ESC}]0;title`);
  });

  test('measures many unterminated control strings in one text', () => {
    const text = `${ESC}P${BEL}`.repeat(20_000) + `${ESC}_`.repeat(20_000)
      + `${ESC}]`.repeat(20_000);

    expect(TextWidth.of(text)).toBe(0);
    expect(TextWidth.cells(text)).toHaveLength(60_000);
  });

  test('takes printable ASCII as a one-column cell per character', () => {
    const ascii = ' !09AZaz~'.repeat(3);

    expect(TextWidth.isPrintableAscii(ascii)).toBe(true);
    expect(TextWidth.isPrintableAscii('')).toBe(true);
    expect(TextWidth.isPrintableAscii('a\tb')).toBe(false);
    expect(TextWidth.isPrintableAscii('a\x7f')).toBe(false);
    expect(TextWidth.isPrintableAscii('ae\u0301')).toBe(false);
    expect(TextWidth.of(ascii)).toBe(ascii.length);
    expect(TextWidth.cells(ascii).map((c) => [c.text, c.width]))
      .toStrictEqual([...ascii].map((c) => [c, 1]));
    // @ts-expect-error: a number for a string, on purpose
    expect(() => TextWidth.isPrintableAscii(1)).toThrow(FlanArgError);
  });

  test('gives the same cells one at a time as all at once', () => {
    const text = `a字é\u{1F1FA}\u{1F1F8}${ESC}[1mx${ESC}]0;t${BEL}e\u0301`;
    const iter = TextWidth.cellIterator(text);

    expect([...{ [Symbol.iterator]: () => iter }]
      .map((c) => [c.text, c.width]))
      .toStrictEqual(TextWidth.cells(text).map((c) => [c.text, c.width]));
    expect(TextWidth.cellIterator('').next().done).toBe(true);
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => TextWidth.cellIterator(null)).toThrow(FlanArgError);
  });

  test('measures many unfinished intermediate sequences in one text', () => {
    const text = `${ESC}(`.repeat(20_000) + `${ESC}(\n\t`.repeat(20_000)
      + `${ESC}!!!`.repeat(20_000);

    expect(TextWidth.of(text)).toBe(0);
    expect(TextWidth.cells(text)).toHaveLength(60_000);
  });
});

describe('escape sequences, against a direct reading of the forms', () => {
  // The escape sequence at the start of a text's tail, by the forms
  // `TextWidth` documents, each written as a pattern: a control sequence; an
  // OSC, through `BEL` or the string terminator if one comes before any
  // `ESC`, `CAN`, or `SUB`, and otherwise up to that or the end of the text;
  // the other control strings likewise, without `BEL`; a sequence with
  // intermediates, which takes in intermediates (`U+00A0` through `U+00AF`
  // among them), the other control characters, `DEL`, the C1 controls, and
  // `U+00FF`, through a final byte (`U+00B0` through `U+00FE`, and any code
  // point above `U+00FF`, among them) if one comes before any `ESC`, `CAN`,
  // or `SUB`, and otherwise up to that or the end of the text; and any other
  // two-character sequence with a final byte. A malformed control sequence
  // is not any of these.
  const SEQUENCE = new RegExp(
    '\\x1b(?:\\[[\\x30-\\x3f]*[\\x20-\\x2f]*[\\x40-\\x7e]'
      + '|\\][^\\x07\\x18\\x1a\\x1b]*(?:\\x07|\\x1b\\\\)?'
      + '|[PX^_][^\\x18\\x1a\\x1b]*(?:\\x1b\\\\)?'
      + '|[\\x20-\\x2f][\\x00-\\x17\\x19\\x1c-\\x2f\\x7f-\\xaf\\xff]*'
      + '(?:[\\x30-\\x7e\\xb0-\\xfe]|[\\ud800-\\udbff][\\udc00-\\udfff]'
      + '|[\\u0100-\\uffff])?'
      + '|[\\x30-\\x5a\\x5c-\\x7e])',
    'y');

  // The cells of a text, by `SEQUENCE`: each escape sequence a zero-width
  // cell, and each grapheme cluster between them by `ClusterWidth` (a cluster
  // holding an `ESC` is that `ESC` alone).
  const directCells = (text) => {
    /** @type {Array<[string, number]>} */
    const result  = [];
    const pushRun = (run) => {
      const walker = new ClusterWalker(run);

      for (let c = walker.next(); c !== null; c = walker.next()) {
        result.push([c, ClusterWidth.of(c)]);
      }
    };
    let runStart = 0;

    for (let i = 0; i < text.length; i++) {
      SEQUENCE.lastIndex = i;
      const match = SEQUENCE.exec(text);
      if (match !== null) {
        pushRun(text.slice(runStart, i));
        result.push([match[0], 0]);
        i += match[0].length - 1;
        runStart = i + 1;
      }
    }

    pushRun(text.slice(runStart));
    return result;
  };

  // A deterministic generator: Tommy Ettinger's `mulberry32` (CC0), with
  // bryc's JavaScript arithmetic (public domain, or MIT), as in the benchmark
  // documents (see `src/tester/README.md`).
  const randomFrom = (seed) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // The pieces texts are made of: the escape introducers, the string ends
  // (`ESC \`, `BEL`, `CAN`, and `SUB`) and the C1 controls (payload in a
  // control string, and part of a sequence with intermediates), other
  // controls and `DEL`, intermediate, parameter, and final bytes of each
  // range, the characters `U+00A0` through `U+00FF` that a sequence with
  // intermediates takes in, wide and combining characters, and whole
  // sequences.
  const PIECES = [
    '\x1b', '\x1b', '\x1b', '\x1b', ']', 'P', 'X', '^', '_', '[', '\\',
    '\x07', '\x9c', '\x85', '\x18', '\x1a', '\n', '\t', '\x7f', '0', '9',
    ';', '?', '=', ' ', '(', '%', '!', '/', 'm', 'M', '@', 'c', '`', '~',
    '7', 'a', '\xa0', '\xaf', '\xb0', 'é', '\xff', '字', '́', '\u{1F468}',
    '\x1b]', '\x1bP', '\x1bX', '\x1b^', '\x1b_', '\x1b[', '\x1b\\', '\x1b(',
    '\x1b#', '\x1b]0;t\x07', '\x1b[31m', '\x1bPq\x1b\\', '\x1bM', '\x1b(B',
    '\x1b(%5', '\x1b7', '\x1bc'
  ];

  test('finds the cells a direct reading finds', () => {
    const random     = randomFrom(0x1b5c);
    const mismatches = [];

    for (let n = 0; n < 5000; n++) {
      const count = 1 + Math.floor(random() * ((n % 10 === 0) ? 100 : 20));
      let   text  = '';
      for (let i = 0; i < count; i++) {
        text += PIECES[Math.floor(random() * PIECES.length)];
      }

      const want  = directCells(text);
      const cells = TextWidth.cells(text).map((c) => [c.text, c.width]);
      const width = want.reduce((sum, [, w]) => sum + w, 0);
      const same  = (cells.length === want.length)
        && cells.every(([t, w], i) => (t === want[i][0]) && (w === want[i][1]));

      if (!same || (TextWidth.of(text) !== width)) {
        mismatches.push(text);
      }
    }

    expect(mismatches).toStrictEqual([]);
  });
});
