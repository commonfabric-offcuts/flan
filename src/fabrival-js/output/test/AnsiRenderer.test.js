import { FabrivalArgumentError } from '@this/error';
import { AnsiRenderer, Color, Palette, Span, SpanKind, Style } from '@this/output';

const ESC = '\x1b';

const palette = new Palette([
  [SpanKind.KEY,    new Style({ bold: true })],
  [SpanKind.STRING, new Style({ color: Color.GREEN })],
  [SpanKind.SYMBOL, new Style({ bold: true, dim: true, color: Color.CYAN })],
  [SpanKind.PAYLOAD, new Style({ dim: true, color: new Color({ rgb: 'a6e22e' }) })]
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
});
