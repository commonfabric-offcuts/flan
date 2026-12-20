import { HighlightedCode } from 'flan-tester/site/HighlightedCode.js';

/**
 * Wraps code as the Tree-sitter CLI does that of one file.
 *
 * @param {string} html The code, as HTML.
 * @returns {string} What the CLI writes.
 */
function wrapped(html) {
  return `<div class="highlight">\n<pre><code>${html}</code></pre>\n</div>\n`;
}

describe('allFromHtml()', () => {
  test('reads each file\'s text, and the kind of each token', () => {
    const codes = HighlightedCode.allFromHtml(
      wrapped('<span class=\'keyword\'>if</span> &lt;&amp;&gt;&quot;&#39;\n<span class=\'number\'>1</span>')
      + wrapped('x'));

    expect(codes.map((code) => code.text)).toStrictEqual(['if <&>"\'\n1', 'x']);
    expect(codes[0].lines).toStrictEqual([
      [{ text: 'if', kind: 'keyword' }, { text: ' <&>"\'', kind: null }],
      [{ text: '1', kind: 'literal' }]
    ]);
  });

  test('gives text the kind of the innermost *span*', () => {
    const [code] = HighlightedCode.allFromHtml(wrapped(
      '<span class=\'string\'>a<span class=\'string escape\'>b</span>c</span>'));

    expect(code.kinds).toStrictEqual(['string', 'escape', 'string']);
  });

  test.each`
    className                  | kind
    ${'boolean'}               | ${'literal'}
    ${'string special symbol'} | ${'symbol'}
    ${'punctuation special'}   | ${'escape'}
    ${'punctuation'}           | ${null}
  `('takes the class `$className` as $kind', ({ className, kind }) => {
    const [code] = HighlightedCode.allFromHtml(
      wrapped(`<span class='${className}'>a</span>`));

    expect(code.kinds).toStrictEqual([kind]);
  });

  test.each`
    html
    ${'<p>a</p>'}
    ${wrapped('<b>a</b>')}
    ${wrapped('&eacute;')}
    ${wrapped('<span class=\'florp\'>a</span>')}
  `('throws for output of another form: $html', ({ html }) => {
    expect(() => HighlightedCode.allFromHtml(html)).toThrow();
  });
});

describe('join()', () => {
  test('joins texts and kinds', () => {
    const code = HighlightedCode.join([
      HighlightedCode.plain('a'), new HighlightedCode('b', ['type'])]);

    expect(code.text).toBe('ab');
    expect(code.kinds).toStrictEqual([null, 'type']);
  });
});
