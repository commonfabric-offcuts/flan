import { CodePart } from 'flan-tester/site/CodePart.js';
import { DocNode } from 'flan-tester/site/DocNode.js';
import { HighlightedCode } from 'flan-tester/site/HighlightedCode.js';
import { HtmlRenderer } from 'flan-tester/site/HtmlRenderer.js';

/** A renderer which has `there` for each link, and makes all Flan a `type`. */
const RENDERER = new HtmlRenderer(
  () => 'there?a&b',
  ({ text, languages }) => languages.includes('flan')
    ? new HighlightedCode(text,
      [...text].map((char) => (char === ' ') ? null : 'type'))
    : null);

describe('render()', () => {
  test('escapes text', () => {
    expect(RENDERER.render([DocNode.text('<a> & "b"')]))
      .toBe('&lt;a&gt; &amp; &quot;b&quot;');
  });

  test('renders a link, its `href` escaped', () => {
    expect(RENDERER.render(
      [new DocNode('link', { url: 'x' }, [DocNode.text('a')])]))
      .toBe('<a href="there?a&amp;b">a</a>');
  });

  test('makes a heading a link to itself, unless it has a link in it', () => {
    const attributes = { level: 2, anchor: 'é' };
    const text       = DocNode.text('a');

    expect(RENDERER.render([new DocNode('heading', attributes, [text])]))
      .toBe('<h2 id="é"><a href="#%C3%A9">a</a></h2>\n');
    expect(RENDERER.render([new DocNode('heading', attributes,
      [new DocNode('link', { url: 'x' }, [text])])]))
      .toBe('<h2 id="é"><a href="there?a&amp;b">a</a></h2>\n');
  });

  test('renders code with its prompts, its output, and its tokens', () => {
    const parts = [
      new CodePart([{ text: 'a <', languages: [] }], { prompt: '$ ' }),
      new CodePart([{ text: 'b c\n\nd', languages: ['flan'] }],
        { prompt: '> ', nextPrompt: '| ' }),
      new CodePart([{ text: '1\n2', languages: [] }], { isOutput: true })
    ];

    expect(RENDERER.render(
      [new DocNode('codeBlock', { kind: 'console', parts })])).toBe([
      '<pre><code><span class="prompt">$ </span>a &lt;',
      '<span class="prompt">&gt; </span><span class="t-type">b</span> <span class="t-type">c</span>',
      '<span class="prompt">|</span>',
      '<span class="prompt">| </span><span class="t-type">d</span>',
      '<span class="output">1',
      '2</span>',
      '</code></pre>',
      ''
    ].join('\n'));
  });
});

describe('labelOf()', () => {
  test('has just the text of a link', () => {
    expect(HtmlRenderer.labelOf([new DocNode('link', { url: 'x' },
      [new DocNode('code', {}, [DocNode.text('a')])])]))
      .toBe('<code>a</code>');
  });
});
