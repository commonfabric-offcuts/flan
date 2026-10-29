import { FabrivalArgumentError } from '@this/error';
import { AnsiRenderer, Color, Palette, Span, SpanKind, Style } from '@this/output';

const ESC = '\x1b';

const palette = new Palette([
  ['key',     new Style({ bold: true })],
  ['string',  new Style({ color: Color.GREEN })],
  ['symbol',  new Style({ bold: true, dim: true, color: Color.CYAN })],
  ['payload', new Style({ dim: true, color: new Color({ rgb: 'a6e22e' }) })]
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
    expect(AnsiRenderer.DEPTHS).toStrictEqual(['16', '256', 'rgb']);
    expect(AnsiRenderer.RESET).toBe(`${ESC}[0m`);
  });

  test('checks its arguments', () => {
    expect(() => new AnsiRenderer('24', palette))
      .toThrow('Unknown color depth: `24`.');
    expect(() => new AnsiRenderer('16', null)).toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('16', palette).render(['x']))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('16', palette).sequenceFor(null))
      .toThrow(FabrivalArgumentError);
  });

  test.each`
    depth    | expected
    ${'16'}  | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[32m"x"${ESC}[0m${ESC}[32m"y"${ESC}[0m}`}
    ${'256'} | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[38;5;2m"x"${ESC}[0m${ESC}[38;5;2m"y"${ESC}[0m}`}
    ${'rgb'} | ${`{${ESC}[1ma${ESC}[0m: ${ESC}[38;2;0;205;0m"x"${ESC}[0m${ESC}[38;2;0;205;0m"y"${ESC}[0m}`}
  `('renders at depth $depth, unstyled spans bare, adjacent spans apart', ({ depth, expected }) => {
    const renderer = new AnsiRenderer(depth, palette);

    expect(renderer.depth).toBe(depth);
    expect(renderer.palette).toBe(palette);
    expect(renderer.render(spans)).toBe(expected);
  });

  test('orders the parameters: bold, dim, then color', () => {
    const symbol = [new Span(SpanKind.SYMBOL, '@s')];

    expect(new AnsiRenderer('16', palette).render(symbol))
      .toBe(`${ESC}[1;2;36m@s${ESC}[0m`);
    expect(new AnsiRenderer('256', palette).render(symbol))
      .toBe(`${ESC}[1;2;38;5;6m@s${ESC}[0m`);
    expect(new AnsiRenderer('rgb', palette).render(symbol))
      .toBe(`${ESC}[1;2;38;2;0;205;205m@s${ESC}[0m`);
  });

  test('writes a derived color at each depth', () => {
    const payload = [new Span(SpanKind.PAYLOAD, 'AQ')];

    expect(new AnsiRenderer('16', palette).render(payload))
      .toBe(`${ESC}[2;33mAQ${ESC}[0m`);
    expect(new AnsiRenderer('256', palette).render(payload))
      .toBe(`${ESC}[2;38;5;148mAQ${ESC}[0m`);
    expect(new AnsiRenderer('rgb', palette).render(payload))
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

    expect(at('16', key)).toBe(`${ESC}[31;47mk${ESC}[0m`);
    expect(at('256', key)).toBe(`${ESC}[38;5;1;48;5;7mk${ESC}[0m`);
    expect(at('rgb', key))
      .toBe(`${ESC}[38;2;205;0;0;48;2;229;229;229mk${ESC}[0m`);
    expect(at('16', string)).toBe(`${ESC}[104m"s"${ESC}[0m`);
    expect(at('256', string)).toBe(`${ESC}[48;5;12m"s"${ESC}[0m`);
    expect(at('rgb', string)).toBe(`${ESC}[48;2;92;92;255m"s"${ESC}[0m`);
    expect(at('16', symbol)).toBe(`${ESC}[1;42m@s${ESC}[0m`);
  });

  test('styles whitespace and indentation, but never a newline', () => {
    const pal = new Palette([
      ['default',     new Style({ background: Color.WHITE })],
      ['whitespace',  new Style({ background: Color.CYAN })],
      ['rightMargin', Style.EMPTY]
    ]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.INTEGER, '1'),
      new Span(SpanKind.WHITESPACE, ' '),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];

    // Width 1, so that the `default` background pads no line.
    expect(new AnsiRenderer('16', pal, { width: 1 }).render(lines)).toBe(
      `${ESC}[47m[${ESC}[0m\n${ESC}[47m  ${ESC}[0m${ESC}[47m1${ESC}[0m`
      + `${ESC}[46m ${ESC}[0m\n${ESC}[47m]${ESC}[0m`);
  });

  test('pads each line through the width when the right margin has a background', () => {
    const margin = new Palette([
      ['rightMargin', new Style({ background: Color.WHITE })]
    ]);
    const lines = [
      new Span(SpanKind.PUNCTUATION, '['),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.INDENT, '  '),
      new Span(SpanKind.STRING, '"\u{1f600}"'),
      new Span(SpanKind.WHITESPACE, '\n'),
      new Span(SpanKind.PUNCTUATION, ']')
    ];
    const pad = (n) => `${ESC}[47m${' '.repeat(n)}${ESC}[0m`;

    expect(new AnsiRenderer('16', margin, { width: 6 }).render(lines))
      .toBe(`[${pad(5)}\n  "\u{1f600}"${pad(1)}\n]${pad(5)}`);
    expect(new AnsiRenderer('16', margin, { width: 1 }).render(lines))
      .toBe('[\n  "\u{1f600}"\n]');
    expect(new AnsiRenderer('16', margin).width).toBe(80);
    expect(new AnsiRenderer('16', margin).render([]).length).toBe(0);
    expect(new AnsiRenderer('16', margin, { width: 3 })
      .render([new Span(SpanKind.INTEGER, '1')]))
      .toBe(`1${pad(2)}`);
  });

  test('pads nothing when the right margin has no background', () => {
    const bold = new Palette([['rightMargin', new Style({ bold: true })]]);
    const one  = [new Span(SpanKind.INTEGER, '1')];

    expect(new AnsiRenderer('16', bold, { width: 10 }).render(one)).toBe('1');
    expect(new AnsiRenderer('16', palette, { width: 10 }).render(one))
      .toBe('1');
  });

  test('checks its width option', () => {
    expect(() => new AnsiRenderer('16', palette, { width: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('16', palette, { width: '80' }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('16', palette, { florp: 1 }))
      .toThrow(FabrivalArgumentError);
    expect(() => new AnsiRenderer('16', palette, null))
      .toThrow(FabrivalArgumentError);
  });
});
