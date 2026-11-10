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

describe('escape sequences', () => {
  const ESC = '\u{1b}';
  const BEL = '\u{7}';
  const ST  = `${ESC}\\`;

  test.each`
    text                          | width | cells
    ${`${ESC}[31mab${ESC}[0m`}    | ${2}  | ${[`${ESC}[31m`, 'a', 'b', `${ESC}[0m`]}
    ${`${ESC}[?25l`}              | ${0}  | ${[`${ESC}[?25l`]}
    ${`${ESC}[1 q`}               | ${0}  | ${[`${ESC}[1 q`]}
    ${`${ESC}]0;title${BEL}x`}    | ${1}  | ${[`${ESC}]0;title${BEL}`, 'x']}
    ${`${ESC}]0;title${ST}x`}     | ${1}  | ${[`${ESC}]0;title${ST}`, 'x']}
    ${`${ESC}Pq${ST}x`}           | ${1}  | ${[`${ESC}Pq${ST}`, 'x']}
    ${`${ESC}Mx`}                 | ${1}  | ${[`${ESC}M`, 'x']}
    ${`a${ESC}`}                  | ${1}  | ${['a', ESC]}
    ${`${ESC}]0;never ends`}      | ${13} | ${null}
    ${`${ESC}]`}                  | ${1}  | ${[ESC, ']']}
    ${`${ESC}]${BEL}`}            | ${0}  | ${[`${ESC}]${BEL}`]}
    ${`${ESC}]a${ST}b${BEL}`}     | ${1}  | ${[`${ESC}]a${ST}`, 'b', BEL]}
    ${`${ESC}]a${BEL}b${ST}`}     | ${1}  | ${[`${ESC}]a${BEL}`, 'b', ST]}
    ${`${ESC}]a${ESC}[mb${BEL}x`} | ${1}  | ${[`${ESC}]a${ESC}[mb${BEL}`, 'x']}
    ${`${ESC}]a${ESC}]b${BEL}x`}  | ${1}  | ${[`${ESC}]a${ESC}]b${BEL}`, 'x']}
    ${`${ESC}]${ESC}]${ESC}]`}    | ${3}  | ${[ESC, ']', ESC, ']', ESC, ']']}
    ${`${ESC}Pq${BEL}x`}          | ${3}  | ${[ESC, 'P', 'q', BEL, 'x']}
    ${`${ESC}Pa${BEL}b${ST}x`}    | ${1}  | ${[`${ESC}Pa${BEL}b${ST}`, 'x']}
    ${`${ESC}_a${ESC}Xb${ST}x`}   | ${1}  | ${[`${ESC}_a${ESC}Xb${ST}`, 'x']}
    ${`${ESC}Xa${ESC}]b${BEL}`}   | ${2}  | ${[ESC, 'X', 'a', `${ESC}]b${BEL}`]}
    ${`${ESC}[12;3`}              | ${5}  | ${[ESC, '[', '1', '2', ';', '3']}
  `('measures $text', ({ text, width, cells }) => {
    expect(TextWidth.of(text)).toBe(width);
    if (cells !== null) {
      expect(TextWidth.cells(text).map((c) => c.text)).toStrictEqual(cells);
    }
  });

  test('reports a recognized sequence as a zero-width cell', () => {
    const [cell] = TextWidth.cells(`${ESC}[31m`);

    expect(cell.width).toBe(0);
    expect(cell.text).toBe(`${ESC}[31m`);
  });

  test('measures many unterminated control strings in one text', () => {
    const text = `${ESC}P${BEL}`.repeat(20_000) + `${ESC}_`.repeat(20_000)
      + `${ESC}]`.repeat(20_000);

    expect(TextWidth.of(text)).toBe(60_000);
  });
});

describe('escape sequences, against a direct scan', () => {
  // The length of the escape sequence at an `ESC`, found by scanning the
  // text from there each time, by the forms `TextWidth` documents.
  const directLengthAt = (text, at) => {
    const next = text.charCodeAt(at + 1);

    if (next === 0x5b) {
      let i = at + 2;
      while ((text.charCodeAt(i) >= 0x30) && (text.charCodeAt(i) <= 0x3f)) {
        i++;
      }
      while ((text.charCodeAt(i) >= 0x20) && (text.charCodeAt(i) <= 0x2f)) {
        i++;
      }
      const final = text.charCodeAt(i);
      return ((final >= 0x40) && (final <= 0x7e)) ? (i + 1 - at) : 0;
    } else if ([0x5d, 0x50, 0x58, 0x5e, 0x5f].includes(next)) {
      for (let i = at + 2; i < text.length; i++) {
        if ((next === 0x5d) && (text[i] === '\x07')) {
          return i + 1 - at;
        } else if (text.startsWith('\x1b\\', i)) {
          return i + 2 - at;
        }
      }
      return 0;
    }

    return ((next >= 0x40) && (next <= 0x5f)) ? 2 : 0;
  };

  // The cells of a text, by `directLengthAt()`: each escape sequence a
  // zero-width cell, and each grapheme cluster between them as `TextWidth`
  // measures it on its own (a cluster holding an `ESC` is that `ESC` alone).
  const segmenter =
    new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const directCells = (text) => {
    const result    = [];
    const pushRun   = (run) => {
      for (const { segment } of segmenter.segment(run)) {
        result.push([segment, TextWidth.of(segment)]);
      }
    };
    let runStart = 0;

    for (let i = 0; i < text.length; i++) {
      const length = (text[i] === '\x1b') ? directLengthAt(text, i) : 0;
      if (length !== 0) {
        pushRun(text.slice(runStart, i));
        result.push([text.slice(i, i + length), 0]);
        i += length - 1;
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

  // The pieces texts are made of: the escape introducers and terminators
  // (`ESC \` and `BEL`, and the C1 string terminator, `CAN`, and `SUB`,
  // which are not terminators here), parameter and final bytes, wide and
  // combining characters, and whole sequences.
  const PIECES = [
    '\x1b', '\x1b', '\x1b', ']', 'P', 'X', '^', '_', '[', '\\', '\x07',
    '\x9c', '\x18', '\x1a', '0', '9', ';', '?', ' ', 'm', 'a', '字', '\u0301',
    '\u{1F468}', '\x1b]', '\x1bP', '\x1bX', '\x1b^', '\x1b_', '\x1b[',
    '\x1b\\', '\x1b]0;t\x07', '\x1b[31m', '\x1bPq\x1b\\', '\x1bM'
  ];

  test('finds the cells a direct scan finds', () => {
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
