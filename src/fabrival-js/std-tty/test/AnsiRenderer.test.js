import { FabrivalArgumentError } from '@this/error';
import { Span, SpanKind } from '@this/output';
import { AnsiRenderer, Color, Palette, Style } from '@this/std-tty';

const ESC = '\x1b';

/** Text of distinct neighbors, for lines long enough to wrap. */
const LONG = 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(5);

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
  test('has the reset sequence', () => {
    expect(AnsiRenderer.RESET).toBe(`${ESC}[0m`);
  });

  test('checks its arguments', () => {
    // @ts-expect-error: `null` for a `Palette`, on purpose
    expect(() => new AnsiRenderer(null)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: strings for spans, on purpose
    expect(() => new AnsiRenderer(palette).render(['x']))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a `Style`, on purpose
    expect(() => new AnsiRenderer(palette).sequenceFor(null))
      .toThrow(FabrivalArgumentError);
  });

  test('renders unstyled spans bare, and adjacent spans apart', () => {
    const renderer = new AnsiRenderer(palette);

    expect(renderer.palette).toBe(palette);
    expect(renderer.render(spans)).toBe(
      `{${ESC}[1ma${ESC}[0m: ${ESC}[32m"x"${ESC}[0m${ESC}[32m"y"${ESC}[0m}`);
  });

  test.each`
    color                         | expected
    ${Color.GREEN}                | ${`${ESC}[32m"x"${ESC}[0m`}
    ${Color.BRIGHT_GREEN}         | ${`${ESC}[92m"x"${ESC}[0m`}
    ${new Color({ index: 2 })}    | ${`${ESC}[38;5;2m"x"${ESC}[0m`}
    ${new Color({ index: 148 })}  | ${`${ESC}[38;5;148m"x"${ESC}[0m`}
    ${new Color({ rgb: '00cd00' })} | ${`${ESC}[38;2;0;205;0m"x"${ESC}[0m`}
    ${new Color({ rgb: 'a6e22e' })} | ${`${ESC}[38;2;166;226;46m"x"${ESC}[0m`}
  `('writes a color in its own form: $expected', ({ color, expected }) => {
    const pal = new Palette([['string', new Style({ color })]]);

    expect(new AnsiRenderer(pal).render([new Span(SpanKind.STRING, '"x"')]))
      .toBe(expected);
  });

  test('writes colors of different forms side by side, each as given', () => {
    const pal = new Palette([
      ['key',    new Style({ color: Color.RED })],
      ['string', new Style({ color: new Color({ index: 28 }) })],
      ['symbol', new Style({ color: new Color({ rgb: '5454b4' }) })]
    ]);
    const mixed = [
      new Span(SpanKind.KEY, 'k'), new Span(SpanKind.STRING, '"s"'),
      new Span(SpanKind.SYMBOL, '@s')
    ];

    expect(new AnsiRenderer(pal).render(mixed)).toBe(
      `${ESC}[31mk${ESC}[0m${ESC}[38;5;28m"s"${ESC}[0m`
      + `${ESC}[38;2;84;84;180m@s${ESC}[0m`);
  });

  test('orders the parameters: bold, dim, then color', () => {
    const symbol = [new Span(SpanKind.SYMBOL, '@s')];
    const blob   = [new Span(SpanKind.BLOB, 'AQ')];

    expect(new AnsiRenderer(palette).render(symbol))
      .toBe(`${ESC}[1;2;36m@s${ESC}[0m`);
    expect(new AnsiRenderer(palette).render(blob))
      .toBe(`${ESC}[2;38;2;166;226;46mAQ${ESC}[0m`);
  });

  test('renders nothing special for an empty palette', () => {
    expect(new AnsiRenderer(new Palette([])).render(spans))
      .toBe('{a: "x""y"}');
  });

  test('writes a background after the foreground, each in its own form', () => {
    const pal = new Palette([
      ['key',    new Style({ color: Color.RED, background: Color.WHITE })],
      ['string', new Style({ background: Color.BRIGHT_BLUE })],
      ['symbol', new Style({ bold: true, background: Color.GREEN })],
      ['int',    new Style({
        color: new Color({ index: 1 }), background: new Color({ index: 7 })
      })],
      ['float',  new Style({
        color:      new Color({ rgb: 'cd0000' }),
        background: new Color({ rgb: 'e5e5e5' })
      })],
      ['type',   new Style({
        color: Color.RED, background: new Color({ rgb: '5c5cff' })
      })]
    ]);
    const at = (kind, text) => {
      return new AnsiRenderer(pal).render([new Span(kind, text)]);
    };

    expect(at(SpanKind.KEY, 'k')).toBe(`${ESC}[31;47mk${ESC}[0m`);
    expect(at(SpanKind.STRING, '"s"')).toBe(`${ESC}[104m"s"${ESC}[0m`);
    expect(at(SpanKind.SYMBOL, '@s')).toBe(`${ESC}[1;42m@s${ESC}[0m`);
    expect(at(SpanKind.INT, '1')).toBe(`${ESC}[38;5;1;48;5;7m1${ESC}[0m`);
    expect(at(SpanKind.FLOAT, '1.'))
      .toBe(`${ESC}[38;2;205;0;0;48;2;229;229;229m1.${ESC}[0m`);
    expect(at(SpanKind.TYPE, 'T'))
      .toBe(`${ESC}[31;48;2;92;92;255mT${ESC}[0m`);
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

    expect(new AnsiRenderer(pal, { width: 50 }).render(lines)).toBe(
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

    // A line of exactly the width gets no padding.
    const full = [
      new Span(SpanKind.PUNCTUATION, 'x'.repeat(50)),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    expect(new AnsiRenderer(margin, { width: 50 }).render(lines))
      .toBe(`[${pad(49)}\n  "a"${pad(45)}\n]${pad(49)}`);
    expect(new AnsiRenderer(margin, { width: 50 }).render(full))
      .toBe(`${'x'.repeat(50)}\n]${pad(49)}`);
    expect(new AnsiRenderer(margin).width).toBe(80);
    expect(new AnsiRenderer(margin).render([]).length).toBe(0);
    expect(new AnsiRenderer(margin, { width: 51 })
      .render([new Span(SpanKind.INT, '1')]))
      .toBe(`1${pad(50)}`);
  });

  test('pads nothing when the right margin has no background', () => {
    const bold = new Palette([['rightMargin', new Style({ bold: true })]]);
    const one  = [new Span(SpanKind.INT, '1')];

    expect(new AnsiRenderer(bold, { width: 50 }).render(one)).toBe('1');
    expect(new AnsiRenderer(palette, { width: 50 }).render(one))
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

    expect(new AnsiRenderer(bordered, { width: 50 }).render(lines)).toBe(
      `${edge(50)}\n`
      + `${edge(1)}[${' '.repeat(47)}${edge(1)}\n`
      + `${edge(1)}  1${' '.repeat(45)}${edge(1)}\n`
      + `${edge(1)}]${' '.repeat(47)}${edge(1)}\n`
      + edge(50));
  });

  test('draws a bare border when its style is empty', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    const across = ' '.repeat(50);
    const rest   = ' '.repeat(48);

    expect(new AnsiRenderer(bordered, { width: 50 }).render(lines))
      .toBe(`${across}\n [${rest}\n ]${rest}\n${across}`);
  });

  test('pads inside a border with the right margin style', () => {
    const bordered = new Palette([
      ['border',      new Style({ background: Color.WHITE })],
      ['rightMargin', new Style({ background: Color.CYAN })]
    ]);
    const one  = [new Span(SpanKind.INT, '1')];
    const edge = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer(bordered, { width: 50 }).render(one)).toBe(
      `${edge(50)}\n${edge(1)}1${ESC}[46m${' '.repeat(47)}${ESC}[0m${edge(1)}\n`
      + edge(50));
  });

  test('wraps a long line at the width, marking each continued piece', () => {
    const text = LONG.slice(0, 148);
    const long = [new Span(SpanKind.PUNCTUATION, text)];

    // The last piece may fill the width; the others give a column to the
    // marker.
    expect(new AnsiRenderer(new Palette([]), { width: 50 }).render(long))
      .toBe(`${text.slice(0, 49)}\\\n${text.slice(49, 98)}\\\n${text.slice(98)}`);
  });

  test('pads each wrapped piece when the right margin has a background', () => {
    const pal  = new Palette([['rightMargin', new Style({ background: Color.WHITE })]]);
    const text = LONG.slice(0, 140);
    const long = [new Span(SpanKind.PUNCTUATION, text)];
    const pad  = `${ESC}[47m${' '.repeat(8)}${ESC}[0m`;

    expect(new AnsiRenderer(pal, { width: 50 }).render(long))
      .toBe(`${text.slice(0, 49)}\\\n${text.slice(49, 98)}\\\n${text.slice(98)}${pad}`);
  });

  test('borders each wrapped piece', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const text     = LONG.slice(0, 142);
    const long     = [new Span(SpanKind.PUNCTUATION, text)];
    const across   = ' '.repeat(50);

    // The content width is 48: 47 columns and the marker, and 48 at the last.
    expect(new AnsiRenderer(bordered, { width: 50 }).render(long))
      .toBe(`${across}\n ${text.slice(0, 47)}\\ \n ${text.slice(47, 94)}\\ \n`
        + ` ${text.slice(94)} \n${across}`);
  });

  test('re-styles a span cut by a wrap on its continuation', () => {
    const pal    = new Palette([['string', new Style({ color: Color.GREEN })]]);
    const string = `"${LONG.slice(0, 98)}"`;
    const long   = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.STRING, string),
      new Span(SpanKind.PUNCTUATION, ']')
    ];
    const green = (t) => `${ESC}[32m${t}${ESC}[0m`;

    expect(new AnsiRenderer(pal, { width: 50 }).render(long))
      .toBe(`[${green(string.slice(0, 48))}\\\n${green(string.slice(48, 97))}\\\n`
        + `${green(string.slice(97))}]`);
  });

  test('gives the marker a column even when the text alone would fit', () => {
    const pal   = new Palette([['string', new Style({ color: Color.GREEN })]]);
    const body  = LONG.slice(0, 47);
    const exact = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.STRING, `"${body}"`),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    // `[` and the string are exactly fifty columns, but `]` still follows.
    expect(new AnsiRenderer(pal, { width: 50 }).render(exact))
      .toBe(`[${ESC}[32m"${body}${ESC}[0m\\\n${ESC}[32m"${ESC}[0m]`);
  });

  test('styles the continuation marker by the palette', () => {
    const pal  = new Palette([['continuation', new Style({ dim: true, color: Color.YELLOW })]]);
    const text = LONG.slice(0, 60);
    const long = [new Span(SpanKind.PUNCTUATION, text)];

    expect(new AnsiRenderer(pal, { width: 50 }).render(long))
      .toBe(`${text.slice(0, 49)}${ESC}[2;33m\\${ESC}[0m\n${text.slice(49)}`);
  });

  test('hangs continuation pieces at the cut line\'s indentation', () => {
    const pal    = new Palette([['indent', new Style({ background: Color.WHITE })]]);
    const string = `"${LONG.slice(0, 60)}"`;
    const long   = [
      new Span(SpanKind.INDENT, '    '),
      new Span(SpanKind.STRING, string)
    ];
    const hang = `${ESC}[47m    ${ESC}[0m`;

    // Width 50 leaves 46 columns after the indent, so the indent hangs: 45
    // columns of text and the marker per continued piece.
    expect(new AnsiRenderer(pal, { width: 50 }).render(long))
      .toBe(`${hang}${string.slice(0, 45)}\\\n${hang}${string.slice(45)}`);
  });

  test('starts continuation pieces flush left when the hang leaves under 20 columns', () => {
    const indent = ' '.repeat(31);
    const string = `"${LONG.slice(0, 38)}"`;
    const long   = [
      new Span(SpanKind.INDENT, indent),
      new Span(SpanKind.STRING, string)
    ];

    // Width 50 would leave 19 columns after the indent.
    expect(new AnsiRenderer(new Palette([]), { width: 50 }).render(long))
      .toBe(`${indent}${string.slice(0, 18)}\\\n${string.slice(18)}`);
  });

  test('borders and marks a wrapped indented line', () => {
    const bordered = new Palette([['border', Style.EMPTY]]);
    const string   = `"${LONG.slice(0, 58)}"`;
    const long     = [
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.STRING, string)
    ];
    const across   = ' '.repeat(50);

    // Width 50 is 48 inside the border, 46 after the hang.
    expect(new AnsiRenderer(bordered, { width: 50 }).render(long))
      .toBe(`${across}\n`
        + `   ${string.slice(0, 45)}\\ \n`
        + `   ${string.slice(45)}${' '.repeat(31)} \n`
        + across);
  });

  test('leaves a line of exactly the width alone', () => {
    const text = LONG.slice(0, 50);
    const line = [new Span(SpanKind.PUNCTUATION, text)];

    expect(new AnsiRenderer(new Palette([]), { width: 50 }).render(line))
      .toBe(text);
  });

  test('shortens a whitespace span cut by a wrap', () => {
    const pal   = new Palette([['whitespace', new Style({ background: Color.WHITE })]]);
    const start = LONG.slice(0, 46);
    const cut   = [
      new Span(SpanKind.PUNCTUATION, start),
      new Span(SpanKind.WHITESPACE, ' '.repeat(52)),
      new Span(SpanKind.PUNCTUATION, 'cd')
    ];
    const white = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer(pal, { width: 50 }).render(cut))
      .toBe(`${start}${white(3)}\\\n${white(49)}\\\ncd`);
  });

  test('draws no border for a `default` background alone', () => {
    const pal = new Palette([['default', new Style({ background: Color.WHITE })]]);
    const one = [new Span(SpanKind.INT, '1')];

    expect(new AnsiRenderer(pal, { width: 50 }).render(one))
      .toBe(`${ESC}[47m1${ESC}[0m${ESC}[47m${' '.repeat(49)}${ESC}[0m`);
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
      new AnsiRenderer(margin, { width: AnsiRenderer.UNLIMITED_WIDTH });

    expect(AnsiRenderer.UNLIMITED_WIDTH).toBe(Infinity);
    expect(renderer.width).toBe(Infinity);
    expect(renderer.render(lines)).toBe(`  ${text}\n1`);
  });

  test('takes no palette with a border at an unlimited width', () => {
    const width = AnsiRenderer.UNLIMITED_WIDTH;

    for (const style of [Style.EMPTY, new Style({ background: Color.WHITE })]) {
      const bordered = new Palette([['border', style]]);

      expect(() => new AnsiRenderer(bordered, { width }))
        .toThrow(FabrivalArgumentError);
      expect(() => new AnsiRenderer(bordered, { width }))
        .toThrow('A palette with a `border` entry needs a limited width.');
    }
  });

  test('takes a width from 50 through 10000, or no limit', () => {
    expect(AnsiRenderer.MIN_WIDTH).toBe(50);
    expect(AnsiRenderer.MAX_WIDTH).toBe(10000);
    expect(new AnsiRenderer(palette, { width: 50 }).width).toBe(50);
    expect(new AnsiRenderer(palette, { width: 10000 }).width)
      .toBe(10000);
    expect(new AnsiRenderer(palette, { width: Infinity }).width)
      .toBe(Infinity);

    for (const width of [49, 1, 0, -50, 50.5, 10001, 2 ** 60]) {
      expect(() => new AnsiRenderer(palette, { width }))
        .toThrow(FabrivalArgumentError);
      expect(() => new AnsiRenderer(palette, { width })).toThrow(
        '`options.width` must be of type `integer from 50 through 10000` or `Infinity`.');
    }
  });

  test('tells whether a width is a number of columns in range', () => {
    for (const [width, inRange] of [
      [49, false], [50, true], [10000, true], [10001, false], [50.5, false],
      ['50', false], [null, false], [AnsiRenderer.UNLIMITED_WIDTH, false]
    ]) {
      expect(AnsiRenderer.isWidthInRange(width)).toBe(inRange);
    }
  });

  test('clamps a column count to the range of widths', () => {
    for (const [columns, width] of [
      [1, 50], [49, 50], [50, 50], [51, 51], [9999, 9999],
      [10000, 10000], [10001, 10000], [2 ** 60, 10000]
    ]) {
      expect(AnsiRenderer.clampWidth(columns)).toBe(width);
    }
  });

  test('checks its width option', () => {
    expect(() => new AnsiRenderer(palette, { width: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer(palette, { width: -Infinity }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer(palette, { width: NaN }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer(palette, { width: '80' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer(palette, { florp: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer(palette, null))
      .toThrow(FabrivalArgumentError);
  });
});

describe('display width', () => {
  const white = new Palette([['rightMargin', new Style({ background: Color.WHITE })]]);
  const text  = (t) => [new Span(SpanKind.STRING, t)];
  const at    = (width) => new AnsiRenderer(white, { width });
  const pad   = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

  test('counts a wide character as two columns when padding', () => {
    expect(at(50).render(text('a字'))).toBe(`a字${pad(47)}`);
    expect(at(50).render(text('e\u0301ab'))).toBe(`e\u0301ab${pad(47)}`);
    expect(at(50).render(text('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}')))
      .toBe(`\u{1F468}\u200D\u{1F469}\u200D\u{1F467}${pad(48)}`);
  });

  test('never splits a cluster when wrapping', () => {
    const a47    = 'a'.repeat(47);
    const a48    = 'a'.repeat(48);
    const accent = 'e\u0301';

    expect(at(50).render(text(`${a47}字cd`))).toBe(`${a47}字\\\ncd${pad(48)}`);

    // The wide character would straddle the cut, so the piece ends a column
    // short, which the padding fills.
    expect(at(50).render(text(`${a48}字字`)))
      .toBe(`${a48}\\${pad(1)}\n字字${pad(46)}`);
    expect(at(50).render(text(accent.repeat(60))))
      .toBe(`${accent.repeat(49)}\\\n${accent.repeat(11)}${pad(39)}`);
  });

  test('writes zero-width text even though it takes no room', () => {
    expect(at(50).render(text('\u200b'))).toBe(`\u200b${pad(50)}`);
  });
});

describe('wrapping at piece edges', () => {
  const pal     = new Palette([
    ['int', new Style({ color: Color.BLUE })],
    ['string',  new Style({ color: Color.GREEN })]
  ]);
  const str     = (t) => new Span(SpanKind.STRING, t);
  const at      = (width) => new AnsiRenderer(pal, { width });
  const green   = (t) => `${ESC}[32m${t}${ESC}[0m`;
  const blue    = (t) => `${ESC}[34m${t}${ESC}[0m`;
  const A49     = 'a'.repeat(49);
  const A48     = 'a'.repeat(48);

  test('cuts between spans when a piece is full at a span\'s end', () => {
    const b49 = 'b'.repeat(49);
    const c49 = 'c'.repeat(49);

    expect(at(50).render([str(A49), str(b49), str(c49)]))
      .toBe(`${green(A49)}\\\n${green(b49)}\\\n${green(c49)}`);
  });

  test('keeps zero-width text at a cut with the text before it', () => {
    expect(at(50).render([str(`${A49}\u200bdef`)]))
      .toBe(`${green(`${A49}\u200b`)}\\\n${green('def')}`);
    expect(at(50).render([str(A49), str('\u200b'), str('def')]))
      .toBe(`${green(A49)}${green('\u200b')}\\\n${green('def')}`);
  });

  test('moves a cluster which would straddle a cut whole to the next piece', () => {
    expect(at(50).render([str(`${A49}e\u0301f`)]))
      .toBe(`${green(A49)}\\\n${green('e\u0301f')}`);
  });

  test('moves a wide character at the start of a span whole to the next piece', () => {
    expect(at(50).render([str(A48), str('\u5b57cd')]))
      .toBe(`${green(A48)}\\\n${green('\u5b57cd')}`);
  });

  test('leaves each piece a column short where a wide character would straddle', () => {
    const wide = (n) => '\u5b57'.repeat(n);

    // The first piece is full at 49 columns and the marker; the second has
    // room for 49 and holds 48.
    expect(at(50).render([str(`a${wide(73)}`)]))
      .toBe(`${green(`a${wide(24)}`)}\\\n${green(wide(24))}\\\n${green(wide(25))}`);
  });

  test('wraps a line of many spans, cutting between and within them', () => {
    const array = [new Span(SpanKind.PUNCTUATION, '[')];

    const digits   =
      Array.from({ length: 40 }, (_unused, i) => String((i % 9) + 1));
    const elements = (from, to) => {
      return digits.slice(from, to).map((d) => `${blue(d)}, `).join('');
    };

    for (const digit of digits) {
      array.push(new Span(SpanKind.INT, digit),
        new Span(SpanKind.PUNCTUATION, ','),
        new Span(SpanKind.WHITESPACE, ' '));
    }

    array.push(new Span(SpanKind.PUNCTUATION, ']'));

    // Sixteen elements fill the first piece after the bracket, and the
    // second piece is cut inside its seventeenth.
    expect(at(50).render(array)).toBe(
      `[${elements(0, 16)}\\\n`
      + `${elements(16, 32)}${blue(digits[32])}\\\n`
      + `, ${elements(33, 40)}]`);
  });

  test('cuts one span into many pieces, the last filling the width', () => {
    const plain = new AnsiRenderer(new Palette([]), { width: 50 });
    const lines = plain.render([str('abcdefghij'.repeat(103))]).split('\n');

    // Twenty pieces of 49 columns and the marker take 980 of the 1030
    // columns, and the last piece holds the remaining fifty.
    expect(lines).toHaveLength(21);
    expect(lines.slice(0, -1).every((l) => /^[a-j]{49}\\$/.test(l))).toBe(true);
    expect(lines.at(-1)).toBe('abcdefghij'.repeat(5));
    expect(lines.map((l) => l.replace(/\\$/, '')).join(''))
      .toBe('abcdefghij'.repeat(103));
  });

  test('hangs every continuation piece of a long indented line', () => {
    const plain = new AnsiRenderer(new Palette([]), { width: 50 });
    const lines = plain.render([
      new Span(SpanKind.INDENT, '    '),
      str('x'.repeat(200))
    ]).split('\n');

    // Each piece is the indentation (or, continued, the hang), 45 columns of
    // text, and the marker; the last piece has no marker.
    expect(lines[0]).toBe(`    ${'x'.repeat(45)}\\`);
    expect(lines.slice(1, -1).every((l) => l === `    ${'x'.repeat(45)}\\`))
      .toBe(true);
    expect(lines.at(-1)).toBe(`    ${'x'.repeat(200 - (45 * (lines.length - 1)))}`);
  });
});
