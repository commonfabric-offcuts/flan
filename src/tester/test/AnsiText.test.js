import { AnsiText } from 'flan-tester/site/AnsiText.js';

/** The escape character. */
const ESC = '\x1b';

describe('htmlOf()', () => {
  test('leaves text with no style as it is, but escaped', () => {
    expect(AnsiText.htmlOf('a <b> & "c"')).toBe('a &lt;b&gt; &amp; &quot;c&quot;');
  });

  test('makes each run of styled text a span, until a reset', () => {
    expect(AnsiText.htmlOf(`a${ESC}[1;31mb${ESC}[0mc`))
      .toBe('a<span style="font-weight: bold; color: #cd0000">b</span>c');
    expect(AnsiText.htmlOf(`${ESC}[2mx${ESC}[mz`))
      .toBe('<span style="opacity: 0.6">x</span>z');
  });

  test.each`
    params                | css
    ${'97'}               | ${'color: #ffffff'}
    ${'103'}              | ${'background-color: #ffff00'}
    ${'38;5;28'}          | ${'color: #008700'}
    ${'48;5;244'}         | ${'background-color: #808080'}
    ${'38;2;166;226;46'}  | ${'color: #a6e22e'}
    ${'48;2;30;30;30'}    | ${'background-color: #1e1e1e'}
  `('takes the color of `$params`', ({ params, css }) => {
    expect(AnsiText.htmlOf(`${ESC}[${params}mx`))
      .toBe(`<span style="${css}">x</span>`);
  });

  test.each([['4'], ['38;3;1'], ['38;5;256']])(
    'is an error for `%s`, which `fvi` does not write', (params) => {
      expect(() => AnsiText.htmlOf(`${ESC}[${params}mx`)).toThrow();
    });
});
