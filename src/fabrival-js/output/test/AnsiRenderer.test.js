import { FabrivalArgumentError } from '@this/error';
import { AnsiRenderer, Color, Palette, Span, SpanKind, Style } from '@this/output';

const ESC = '\x1b';

const palette = new Palette([
  ['key',     new Style({ bold: true })],
  ['string',  new Style({ color: Color.GREEN })],
  ['symbol',  new Style({ bold: true, dim: true, color: Color.CYAN })],
  ['blob', new Style({ dim: true, color: new Color({ rgb: 'a6e22e' }) })]
]);

const spans = [
  new Span(SpanKind.PUNCTUATION, '{'),
  new Span(SpanKind.KEY, 'a'),
  new Span(SpanKind.PUNCTUATION, ':'),
  new Span(SpanKind.WHITESPACE, ' '),
  new Span(SpanKind.STRING, '"x"'),
  new Span(SpanKind.STRING, '"y"'),
  new Span(SpanKind.PUNCTUATION, '}')
];

describe('AnsiRenderer', () => {
  test('has the three depths', () => {
    expect(AnsiRenderer.DEPTHS).toStrictEqual(['ansi16', 'xterm256', 'rgb']);
    expect(AnsiRenderer.RESET).toBe(`${ESC}[0m`);
  });

  test('checks its arguments', () => {
    expect(() => new AnsiRenderer('24', palette))
      .toThrow('Unknown color depth: `24`.');
    expect(() => new AnsiRenderer('ansi16', null)).toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette).render(['x']))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette).sequenceFor(null))
      .toThrow(FabrivalArgumentError);
  });

  test.each`
    depth    | expected
    ${'ansi16'}  | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[32m"x"${ESC}[0m${ESC}[32m"y"${ESC}[0m}`}
    ${'xterm256'} | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[38;5;2m"x"${ESC}[0m${ESC}[38;5;2m"y"${ESC}[0m}`}
    ${'rgb'} | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[38;2;0;205;0m"x"${ESC}[0m${ESC}[38;2;0;205;0m"y"${ESC}[0m}`}
  `('renders at depth $depth, unstyled spans bare, adjacent spans apart', ({ depth, expected }) => {
    const renderer = new AnsiRenderer(depth, palette);

    expect(renderer.depth).toBe(depth);
    expect(renderer.palette).toBe(palette);
    expect(renderer.render(spans)).toBe(expected);
  });

  test('orders the parameters: bold, dim, then color', () => {
    const symbol = [new Span(SpanKind.SYMBOL, '@s')];

    expect(new AnsiRenderer('ansi16', palette).render(symbol))
      .toBe(`${ESC}[1;2;36m@s${ESC}[0m`);
    expect(new AnsiRenderer('xterm256', palette).render(symbol))
      .toBe(`${ESC}[1;2;38;5;6m@s${ESC}[0m`);
    expect(new AnsiRenderer('rgb', palette).render(symbol))
      .toBe(`${ESC}[1;2;38;2;0;205;205m@s${ESC}[0m`);
  });

  test('writes a derived color at each depth', () => {
    const bytes = [new Span(SpanKind.BLOB, 'AQ')];

    expect(new AnsiRenderer('ansi16', palette).render(bytes))
      .toBe(`${ESC}[2;33mAQ${ESC}[0m`);
    expect(new AnsiRenderer('xterm256', palette).render(bytes))
      .toBe(`${ESC}[2;38;5;148mAQ${ESC}[0m`);
    expect(new AnsiRenderer('rgb', palette).render(bytes))
      .toBe(`${ESC}[2;38;2;166;226;46mAQ${ESC}[0m`);
  });

  test('renders nothing special for an empty palette', () => {
    expect(new AnsiRenderer('rgb', new Palette([])).render(spans))
      .toBe('{a: "x""y"}');
  });

  test('writes a background after the foreground, at each depth', () => {
    const pal = new Palette([
      ['key',    new Style({ color: Color.RED, background: Color.WHITE })],
      ['string', new Style({ background: Color.BRIGHT_BLUE })],
      ['symbol', new Style({ bold: true, background: Color.GREEN })]
    ]);
    const key    = [new Span(SpanKind.KEY, 'k')];
    const string = [new Span(SpanKind.STRING, '"s"')];
    const symbol = [new Span(SpanKind.SYMBOL, '@s')];
    const at     = (depth, what) => new AnsiRenderer(depth, pal).render(what);

    expect(at('ansi16', key)).toBe(`${ESC}[31;47mk${ESC}[0m`);
    expect(at('xterm256', key)).toBe(`${ESC}[38;5;1;48;5;7mk${ESC}[0m`);
    expect(at('rgb', key))
      .toBe(`${ESC}[38;2;205;0;0;48;2;229;229;229mk${ESC}[0m`);
    expect(at('ansi16', string)).toBe(`${ESC}[104m"s"${ESC}[0m`);
    expect(at('xterm256', string)).toBe(`${ESC}[48;5;12m"s"${ESC}[0m`);
    expect(at('rgb', string)).toBe(`${ESC}[48;2;92;92;255m"s"${ESC}[0m`);
    expect(at('ansi16', symbol)).toBe(`${ESC}[1;42m@s${ESC}[0m`);
  });

  test('styles whitespace and indentation, but never a newline', () => {
    const pal = new Palette([
      ['whitespace', new Style({ background: Color.CYAN })],
      ['indent',     new Style({ background: Color.WHITE })]
    ]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.INT, '1'),
      new Span(SpanKind.WHITESPACE, ' '),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    expect(new AnsiRenderer('ansi16', pal, { width: 4 }).render(lines)).toBe(
      `[\n${ESC}[47m  ${ESC}[0m1${ESC}[46m ${ESC}[0m\n]`);
  });

  test('pads each line through the width when the right margin has a background', () => {
    const margin = new Palette([
      ['rightMargin', new Style({ background: Color.WHITE })]
    ]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.STRING, '"a"'),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];
    const pad = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer('ansi16', margin, { width: 6 }).render(lines))
      .toBe(`[${pad(5)}\n  "a"${pad(1)}\n]${pad(5)}`);
    expect(new AnsiRenderer('ansi16', margin, { width: 5 }).render(lines))
      .toBe(`[${pad(4)}\n  "a"\n]${pad(4)}`);
    expect(new AnsiRenderer('ansi16', margin).width).toBe(80);
    expect(new AnsiRenderer('ansi16', margin).render([]).length).toBe(0);
    expect(new AnsiRenderer('ansi16', margin, { width: 3 })
      .render([new Span(SpanKind.INT, '1')]))
      .toBe(`1${pad(2)}`);
  });

  test('pads nothing when the right margin has no background', () => {
    const bold = new Palette([['rightMargin', new Style({ bold: true })]]);
    const one  = [new Span(SpanKind.INT, '1')];

    expect(new AnsiRenderer('ansi16', bold, { width: 10 }).render(one)).toBe('1');
    expect(new AnsiRenderer('ansi16', palette, { width: 10 }).render(one))
      .toBe('1');
  });

  test('draws a border when the palette names it', () => {
    const white  = new Style({ background: Color.WHITE });
    const bordered = new Palette([['border', white]]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.INT, '1'),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];
    const edge = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer('ansi16', bordered, { width: 8 }).render(lines)).toBe(
      `${edge(8)}\n`
      + `${edge(1)}[     ${edge(1)}\n`
      + `${edge(1)}  1   ${edge(1)}\n`
      + `${edge(1)}]     ${edge(1)}\n`
      + edge(8));
  });

  test('draws a bare border when its style is empty', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    expect(new AnsiRenderer('ansi16', bordered, { width: 5 }).render(lines))
      .toBe('     \n [   \n ]   \n     ');
  });

  test('pads inside a border with the right margin style', () => {
    const bordered = new Palette([
      ['border',      new Style({ background: Color.WHITE })],
      ['rightMargin', new Style({ background: Color.CYAN })]
    ]);
    const one  = [new Span(SpanKind.INT, '1')];
    const edge = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer('ansi16', bordered, { width: 6 }).render(one)).toBe(
      `${edge(6)}\n${edge(1)}1${ESC}[46m   ${ESC}[0m${edge(1)}\n${edge(6)}`);
  });

  test('wraps a long line at the width, marking each continued piece', () => {
    const long = [new Span(SpanKind.PUNCTUATION, 'abcdefghij')];

    // The last piece may fill the width; the others give a column to the
    // marker.
    expect(new AnsiRenderer('ansi16', new Palette([]), { width: 4 }).render(long))
      .toBe('abc\\\ndef\\\nghij');
  });

  test('pads each wrapped piece when the right margin has a background', () => {
    const pal  = new Palette([['rightMargin', new Style({ background: Color.WHITE })]]);
    const long = [new Span(SpanKind.PUNCTUATION, 'abcdefghij')];

    expect(new AnsiRenderer('ansi16', pal, { width: 4 }).render(long))
      .toBe('abc\\\ndef\\\nghij');
  });

  test('borders each wrapped piece', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const long     = [new Span(SpanKind.PUNCTUATION, 'abcde')];

    expect(new AnsiRenderer('ansi16', bordered, { width: 4 }).render(long))
      .toBe('    \n a\\ \n b\\ \n c\\ \n de \n    ');
  });

  test('re-styles a span cut by a wrap on its continuation', () => {
    const pal  = new Palette([['string', new Style({ color: Color.GREEN })]]);
    const long = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.STRING, '"abcde"'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    expect(new AnsiRenderer('ansi16', pal, { width: 4 }).render(long))
      .toBe(`[${ESC}[32m"a${ESC}[0m\\\n${ESC}[32mbcd${ESC}[0m\\\n`
        + `${ESC}[32me"${ESC}[0m]`);
  });

  test('gives the marker a column even when the text alone would fit', () => {
    const pal   = new Palette([['string', new Style({ color: Color.GREEN })]]);
    const exact = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.STRING, '"ab"'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    // `["ab"` is exactly five columns, but `]` still follows.
    expect(new AnsiRenderer('ansi16', pal, { width: 5 }).render(exact))
      .toBe(`[${ESC}[32m"ab${ESC}[0m\\\n${ESC}[32m"${ESC}[0m]`);
  });

  test('styles the continuation marker by the palette', () => {
    const pal  = new Palette([['continuation', new Style({ dim: true, color: Color.YELLOW })]]);
    const long = [new Span(SpanKind.PUNCTUATION, 'abcdef')];

    expect(new AnsiRenderer('ansi16', pal, { width: 4 }).render(long))
      .toBe(`abc${ESC}[2;33m\\${ESC}[0m\ndef`);
  });

  test('hangs continuation pieces at the cut line\'s indentation', () => {
    const pal  = new Palette([['indent', new Style({ background: Color.WHITE })]]);
    const long = [
      new Span(SpanKind.INDENT, '    '),
      new Span(SpanKind.STRING, '"abcdefghijklmnopqrstuvwxyz0123456789"')
    ];
    const hang = `${ESC}[47m    ${ESC}[0m`;

    // Width 30 leaves 26 columns after the indent, so the indent hangs: 25
    // columns of text and the marker per continued piece.
    expect(new AnsiRenderer('ansi16', pal, { width: 30 }).render(long))
      .toBe(`${hang}"abcdefghijklmnopqrstuvwx\\\n${hang}yz0123456789"`);
  });

  test('starts continuation pieces flush left when the hang leaves under 20 columns', () => {
    const long = [
      new Span(SpanKind.INDENT, '    '),
      new Span(SpanKind.STRING, '"abcdefghijklmnopqrstuvwxyz"')
    ];

    // Width 23 would leave 19 columns after the indent.
    expect(new AnsiRenderer('ansi16', new Palette([]), { width: 23 }).render(long))
      .toBe(`    "abcdefghijklmnopq\\\nrstuvwxyz"`);
  });

  test('borders and marks a wrapped indented line', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const long     = [
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.STRING, '"abcdefghijklmnopqrstuvwxyz"')
    ];

    // Width 26 is 24 inside the border, 22 after the hang.
    expect(new AnsiRenderer('ansi16', bordered, { width: 26 }).render(long))
      .toBe('                          \n'
        + '   "abcdefghijklmnopqrst\\ \n'
        + '   uvwxyz"                \n'
        + '                          ');
  });

  test('leaves a line of exactly the width alone', () => {
    const line = [new Span(SpanKind.PUNCTUATION, 'abcd')];

    expect(new AnsiRenderer('ansi16', new Palette([]), { width: 4 }).render(line))
      .toBe('abcd');
  });

  test('shortens a whitespace span cut by a wrap', () => {
    const pal   = new Palette([['whitespace', new Style({ background: Color.WHITE })]]);
    const cut   = [
      new Span(SpanKind.PUNCTUATION, 'ab'),
      new Span(SpanKind.WHITESPACE, '    '),
      new Span(SpanKind.PUNCTUATION, 'cd')
    ];

    expect(new AnsiRenderer('ansi16', pal, { width: 4 }).render(cut))
      .toBe(`ab${ESC}[47m ${ESC}[0m\\\n${ESC}[47m   ${ESC}[0m\\\ncd`);
  });

  test('draws no border for a `default` background alone', () => {
    const pal = new Palette([['default', new Style({ background: Color.WHITE })]]);
    const one = [new Span(SpanKind.INT, '1')];

    expect(new AnsiRenderer('ansi16', pal, { width: 3 }).render(one))
      .toBe(`${ESC}[47m1${ESC}[0m${ESC}[47m  ${ESC}[0m`);
  });

  test('neither wraps nor pads at an unlimited width', () => {
    const margin = new Palette([
      ['rightMargin',  new Style({ background: Color.WHITE })],
      ['continuation', new Style({ bold: true })]
    ]);
    const text     = 'abcdefghij'.repeat(500);
    const lines    = [
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.PUNCTUATION, text),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INT, '1')
    ];
    const renderer =
      new AnsiRenderer('ansi16', margin, { width: AnsiRenderer.UNLIMITED_WIDTH });

    expect(AnsiRenderer.UNLIMITED_WIDTH).toBe(Infinity);
    expect(renderer.width).toBe(Infinity);
    expect(renderer.render(lines)).toBe(`  ${text}\n1`);
  });

  test('takes no palette with a border at an unlimited width', () => {
    const width = AnsiRenderer.UNLIMITED_WIDTH;

    for (const style of [Style.EMPTY, new Style({ background: Color.WHITE })]) {
      const bordered = new Palette([['border', style]]);

      expect(() => new AnsiRenderer('ansi16', bordered, { width }))
        .toThrow(FabrivalArgumentError);
      expect(() => new AnsiRenderer('ansi16', bordered, { width }))
        .toThrow('A palette with a `border` entry needs a limited width.');
    }
  });

  test('checks its width option', () => {
    expect(() => new AnsiRenderer('ansi16', palette, { width: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette, { width: -Infinity }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette, { width: NaN }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette, { width: '80' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette, { florp: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('ansi16', palette, null))
      .toThrow(FabrivalArgumentError);
  });
});

describe('display width', () => {
  const white = new Palette([['rightMargin', new Style({ background: Color.WHITE })]]);
  const text  = (t) => [new Span(SpanKind.STRING, t)];
  const at    = (width) => new AnsiRenderer('ansi16', white, { width });
  const pad   = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

  test('counts a wide character as two columns when padding', () => {
    expect(at(5).render(text('a字'))).toBe(`a字${pad(2)}`);
    expect(at(5).render(text('e\u0301ab'))).toBe(`e\u0301ab${pad(2)}`);
    expect(at(5).render(text('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}')))
      .toBe(`\u{1F468}\u200D\u{1F469}\u200D\u{1F467}${pad(3)}`);
  });

  test('never splits a cluster when wrapping', () => {
    expect(at(5).render(text('ab字cd'))).toBe(`ab字\\\ncd${pad(3)}`);
    expect(at(3).render(text('ab字'))).toBe(`ab\\\n字${pad(1)}`);
    expect(at(2).render(text('e\u0301e\u0301e\u0301')))
      .toBe(`e\u0301\\\ne\u0301e\u0301`);
  });

  test('writes zero-width text even though it takes no room', () => {
    expect(at(4).render(text('\u200b'))).toBe(`\u200b${pad(4)}`);
  });
});

describe('wrapping at piece edges', () => {
  const pal     = new Palette([
    ['int', new Style({ color: Color.BLUE })],
    ['string',  new Style({ color: Color.GREEN })]
  ]);
  const str     = (t) => new Span(SpanKind.STRING, t);
  const at      = (width) => new AnsiRenderer('ansi16', pal, { width });
  const green   = (t) => `${ESC}[32m${t}${ESC}[0m`;
  const blue    = (t) => `${ESC}[34m${t}${ESC}[0m`;

  test('cuts between spans when a piece is full at a span\'s end', () => {
    expect(at(4).render([str('abc'), str('def'), str('ghi')]))
      .toBe(`${green('abc')}\\\n${green('def')}\\\n${green('ghi')}`);
  });

  test('keeps zero-width text at a cut with the text before it', () => {
    expect(at(4).render([str('abc\u200bdef')]))
      .toBe(`${green('abc\u200b')}\\\n${green('def')}`);
    expect(at(4).render([str('abc'), str('\u200b'), str('def')]))
      .toBe(`${green('abc')}${green('\u200b')}\\\n${green('def')}`);
  });

  test('moves a cluster which would straddle a cut whole to the next piece', () => {
    expect(at(4).render([str('abce\u0301f')]))
      .toBe(`${green('abc')}\\\n${green('e\u0301f')}`);
  });

  test('moves a wide character at the start of a span whole to the next piece', () => {
    expect(at(4).render([str('ab'), str('\u5b57cd')]))
      .toBe(`${green('ab')}\\\n${green('\u5b57cd')}`);
  });

  test('leaves each piece a column short where a wide character would straddle', () => {
    expect(at(4).render([str('a\u5b57\u5b57\u5b57\u5b57')]))
      .toBe(`${green('a\u5b57')}\\\n${green('\u5b57')}\\\n${green('\u5b57\u5b57')}`);
  });

  test('wraps a line of many spans, cutting between and within them', () => {
    const array = [new Span(SpanKind.PUNCTUATION, '[')];

    for (const digit of ['1', '2', '3', '4', '5', '6']) {
      array.push(new Span(SpanKind.INT, digit),
        new Span(SpanKind.PUNCTUATION, ','),
        new Span(SpanKind.WHITESPACE, ' '));
    }

    array.push(new Span(SpanKind.PUNCTUATION, ']'));

    expect(at(8).render(array)).toBe(
      `[${blue('1')}, ${blue('2')}, \\\n`
      + `${blue('3')}, ${blue('4')}, ${blue('5')}\\\n`
      + `, ${blue('6')}, ]`);
  });

  test('cuts one span into many pieces, the last filling the width', () => {
    const plain = new AnsiRenderer('ansi16', new Palette([]), { width: 10 });
    const lines = plain.render([str('abcdefghij'.repeat(100))]).split('\n');

    // 110 pieces of nine columns and the marker take 990 of the 1000
    // columns, and the last piece holds the remaining ten.
    expect(lines).toHaveLength(111);
    expect(lines.slice(0, -1).every((l) => /^[a-j]{9}\\$/.test(l))).toBe(true);
    expect(lines.at(-1)).toBe('abcdefghij');
    expect(lines.map((l) => l.replace(/\\$/, '')).join(''))
      .toBe('abcdefghij'.repeat(100));
  });

  test('hangs every continuation piece of a long indented line', () => {
    const plain = new AnsiRenderer('ansi16', new Palette([]), { width: 30 });
    const lines = plain.render([
      new Span(SpanKind.INDENT, '    '),
      str('x'.repeat(200))
    ]).split('\n');

    // Each piece is the indentation (or, continued, the hang), 25 columns of
    // text, and the marker; the last piece has no marker.
    expect(lines[0]).toBe(`    ${'x'.repeat(25)}\\`);
    expect(lines.slice(1, -1).every((l) => l === `    ${'x'.repeat(25)}\\`))
      .toBe(true);
    expect(lines.at(-1)).toBe(`    ${'x'.repeat(200 - (25 * (lines.length - 1)))}`);
  });
});
