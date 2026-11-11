import stringWidth from 'string-width';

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

  test('checks its arguments', () => {
    expect(() => TextWidth.of(1)).toThrow(FabrivalArgumentError);
    expect(() => TextWidth.cells(null)).toThrow(FabrivalArgumentError);
    expect(() => new TextCell('', 1)).toThrow(FabrivalArgumentError);
    expect(() => new TextCell('a', 3)).toThrow(FabrivalArgumentError);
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
    ${`${ESC}7x`}                     | ${2}  | ${[ESC, '7', 'x']}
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
    ${`${ESC}]a${ESC}7x`}             | ${2}  | ${[`${ESC}]a`, ESC, '7', 'x']}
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
});

describe('escape sequences, against a direct reading of the forms', () => {
  // The escape sequence at the start of a text's tail, by the forms
  // `TextWidth` documents, each written as a pattern: a control sequence; an
  // OSC, through `BEL` or the string terminator if one comes before any
  // `ESC`, `CAN`, or `SUB`, and otherwise up to that or the end of the text;
  // the other control strings likewise, without `BEL`; and any other
  // two-character sequence. A malformed control sequence is none of these.
  const SEQUENCE = new RegExp(
    '\\x1b(?:\\[[\\x30-\\x3f]*[\\x20-\\x2f]*[\\x40-\\x7e]'
      + '|\\][^\\x07\\x18\\x1a\\x1b]*(?:\\x07|\\x1b\\\\)?'
      + '|[PX^_][^\\x18\\x1a\\x1b]*(?:\\x1b\\\\)?'
      + '|[\\x40-\\x5a\\x5c-\\x5f])',
    'y');

  // The width of a grapheme cluster: `string-width`'s, clamped to the widths
  // a cell may have, except that `SUB` takes one column.
  const clusterWidth = (cluster) => {
    if (cluster === '\x1a') {
      return 1;
    }

    const width = stringWidth(cluster, { countAnsiEscapeCodes: true });
    return Math.min(Math.max(width, 0), 2);
  };

  // The cells of a text, by `SEQUENCE`: each escape sequence a zero-width
  // cell, and each grapheme cluster between them by `clusterWidth()` (a
  // cluster holding an `ESC` is that `ESC` alone).
  const segmenter =
    new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const directCells = (text) => {
    /** @type {Array<[string, number]>} */
    const result  = [];
    const pushRun = (run) => {
      for (const { segment } of segmenter.segment(run)) {
        result.push([segment, clusterWidth(segment)]);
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

  // A deterministic generator (`mulberry32`, as `src/tester/bench/` uses).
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
  // (`ESC \`, `BEL`, `CAN`, and `SUB`) and the C1 string terminator (which is
  // payload), other controls, parameter and final bytes, wide and combining
  // characters, and whole sequences.
  const PIECES = [
    '\x1b', '\x1b', '\x1b', ']', 'P', 'X', '^', '_', '[', '\\', '\x07',
    '\x9c', '\x18', '\x1a', '\n', '0', '9', ';', '?', ' ', 'm', 'M', '7',
    'a', '字', '́', '\u{1F468}', '\x1b]', '\x1bP', '\x1bX', '\x1b^',
    '\x1b_', '\x1b[', '\x1b\\', '\x1b]0;t\x07', '\x1b[31m', '\x1bPq\x1b\\',
    '\x1bM'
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
