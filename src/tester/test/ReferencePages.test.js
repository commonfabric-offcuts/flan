import { ReferenceArg } from 'flan-tester/reference/ReferenceArg.js';
import { ReferencePages } from 'flan-tester/site/ReferencePages.js';
import { ReferenceFixture } from 'flan-tester/test/ReferenceFixture.js';

const { argOf, classOf, constOf, functionOf, namespaceOf, render } =
  ReferenceFixture;

/**
 * Renders the page of a namespace, `core:n` by default.
 *
 * @param {object} [fields] The namespace's fields which differ.
 * @returns {string} The page, as HTML.
 */
function pageOf(fields = {}) {
  const namespace = namespaceOf(fields);

  return render([namespace]).htmlAt(`${namespace.scheme}/n.html`);
}

/**
 * Gets what each entry of a page's summary begins with.
 *
 * @param {string} html The page.
 * @returns {Array<string>} What each is, in order.
 */
function briefsOf(html) {
  return [...html.matchAll(/<li><a href="[^"]*"><code>([^<]*)/g)]
    .map((match) => match[1]);
}

/**
 * Gets the names in the headings of a page's entries.
 *
 * @param {string} html The page.
 * @returns {Array<string>} The names, in order.
 */
function headingsOf(html) {
  return [...html.matchAll(/<h3 [^>]*><a [^>]*><code>(\w*)/g)]
    .map((match) => match[1]);
}

describe('a namespace\'s page', () => {
  test('has the whole layout', () => {
    expect(pageOf({
      exports: [
        functionOf('f', {
          args:      [argOf('a', 'required', 'Int'), argOf('b', 'opt', 'String')],
          doc:       'Does it. See [g](./n.flan#x).\n\n```console\n$ x\n```',
          resultDoc: 'The result.'
        }),
        constOf('X')
      ]
    })).toBe(`\
<h1 id="coren"><a href="#coren"><code>core:n</code></a></h1>
<pre><code>import { f, X } from core:n
</code></pre>
<p>Source: <a href="file:src/n.flan"><code>src/n.flan</code></a></p>
<p>A namespace. And more.</p>
<h2 id="summary"><a href="#summary">Summary</a></h2>
<ul>
<li><a href="#x"><code>X</code></a>: A X.</li>
<li><a href="#f"><code>f(a, b?)</code></a>: Does it.</li>
</ul>
<h2 id="constants"><a href="#constants">Constants</a></h2>
<h3 id="x"><a href="#x"><code>X</code></a></h3>
<pre><code>X :: Int
</code></pre>
<p>A X. And more.</p>
<h2 id="functions"><a href="#functions">Functions</a></h2>
<h3 id="f"><a href="#f"><code>f()</code></a></h3>
<pre><code>f(a :: Int, b :: ?String) :: Int
</code></pre>
<p>Does it. See <a href="#x">g</a>.</p>
<p><strong>Arguments:</strong></p>
<ul>
<li><code>a :: Int</code>: Doc of a.</li>
<li><code>b :: ?String</code> (optional): Doc of b.</li>
</ul>
<p><strong>Returns</strong> <code>Int</code>: The result.</p>
<p><strong>Example:</strong></p>
<pre><code><span class="prompt">$ </span>x
</code></pre>
`);
  });

  test('has code of the kind which each block is', () => {
    const doc = render([namespaceOf({
      exports: [functionOf('f', { doc: 'A.\n\n```console\n$ x\n```' })]
    })]).docAt('core/n.html');

    expect(doc.nodesOf('codeBlock').map((node) => node.get('kind')))
      .toStrictEqual(['flan', 'signature', 'console']);
  });

  test('has a skeleton\'s file as one, and not as the source', () => {
    expect(pageOf({ isSkeleton: true })).toContain(
      '<p>Source: built in, and declared for these docs by a '
        + '<a href="file:src/n.flan">skeleton</a></p>');
  });

  test('has the exports of a module and its skeleton together', () => {
    const skeleton = namespaceOf({
      sourcePath: 'src/s/n.flan',
      doc:        '',
      exports:    [
        functionOf('g', { doc: 'See [f](../n.flan#f).' }),
        constOf('A', { doc: 'See [x](./x.md).' })
      ],
      isSkeleton: true
    });
    const pages    = render([namespaceOf({
      exports: [
        functionOf('h', { doc: 'See [g](./s/n.flan#g).' }),
        functionOf('f', { doc: 'See [x](./x.md).' })
      ],
      skeleton
    })]);
    const html     = pages.htmlAt('core/n.html');

    expect(pages.docAt('core/n.html').sources)
      .toStrictEqual(['src/n.flan', 'src/s/n.flan']);
    expect(html).toContain('import { A, f, g, h } from core:n');
    expect(html).toContain(
      '<p>Source: <a href="file:src/n.flan"><code>src/n.flan</code></a>, but '
        + 'for <code>A</code> and <code>g</code>, which are built in, and '
        + 'declared for these docs by a <a href="file:src/s/n.flan">skeleton'
        + '</a></p>\n<p>A namespace. And more.</p>\n<h2 id="summary">');
    expect(headingsOf(html)).toStrictEqual(['A', 'f', 'g', 'h']);

    // Each doc's links are relative to the file it is in, and one to either
    // file is to the page.
    expect(html).toContain(
      '<code>A</code></a>: See <a href="file:src/s/x.md">x</a>.</li>');
    expect(html).toContain(
      '<code>f()</code></a>: See <a href="file:src/x.md">x</a>.</li>');
    expect(html).toContain('<code>g()</code></a>: See <a href="#f">f</a>.</li>');
    expect(html).toContain('<code>h()</code></a>: See <a href="#g">g</a>.</li>');
  });

  test.each`
    names              | expected
    ${['a']}           | ${'<code>a</code>, which is built in'}
    ${['b', 'a']}      | ${'<code>a</code> and <code>b</code>, which are built in'}
    ${['c', 'b', 'a']} | ${'<code>a</code>, <code>b</code>, and <code>c</code>, which are built in'}
  `('lists what is built in beside a module: $names', ({ names, expected }) => {
    const skeleton = namespaceOf(
      { isSkeleton: true, exports: names.map((name) => constOf(name)) });

    expect(pageOf({ skeleton })).toContain(`, but for ${expected}`);
  });

  test('has a notice for `sys:`, in place of an import', () => {
    const html = pageOf({ scheme: 'sys' });

    expect(html).toMatch(/<\/h1>\n<p><strong>Internal:<\/strong> This namespace is part of [^\n]* See <a href="imports\.html#sys"><code>sys:<\/code><\/a> in the manual\.<\/p>\n<p>Source: [^\n]*\n<p>A namespace\./);
    expect(html).not.toContain('<pre>');
    expect(pageOf()).not.toContain('Internal:');
  });

  test('imports a constant whose name is in the prelude by another', () => {
    expect(pageOf(
      { exports: [constOf('x', { isInPrelude: true }), constOf('y')] }))
      .toContain('<code>import { x: coreX, y } from core:n\n');
  });

  test('imports the namespace where the names do not fit on a line', () => {
    const importOf = (name) =>
      /import [^\n]*/.exec(pageOf({ exports: [functionOf(name)] }))?.[0];

    // Each line is `import { <name> } from core:n`, of 23 characters more.
    expect(importOf('a'.repeat(57)))
      .toBe(`import { ${'a'.repeat(57)} } from core:n`);
    expect(importOf('a'.repeat(58))).toBe('import n from core:n');
  });

  test('sorts each section by name, with case ignored', () => {
    const html = pageOf({
      exports: [
        functionOf('g'), constOf('b'), constOf('a'), constOf('C'),
        functionOf('F'), constOf('B')
      ]
    });

    expect(briefsOf(html)).toStrictEqual(['a', 'B', 'b', 'C', 'F()', 'g()']);
    expect(headingsOf(html)).toStrictEqual(['a', 'B', 'b', 'C', 'F', 'g']);
    expect(html).toContain('import { a, B, b, C, F, g } from core:n');
  });

  test('links to the anchors of names which differ only in case', () => {
    const html = pageOf(
      { exports: [constOf('F'), functionOf('f'), functionOf('functions')] });

    expect([...html.matchAll(/<li><a href="([^"]*)"/g)].map((m) => m[1]))
      .toStrictEqual(['#f', '#f-1', '#functions-1']);
    expect([...html.matchAll(/<h3 id="([^"]*)"/g)].map((m) => m[1]))
      .toStrictEqual(['f', 'f-1', 'functions-1']);
  });
});

describe('a function\'s entry', () => {
  test('nests what an argument\'s doc has in the argument\'s item', () => {
    const arg = new ReferenceArg({
      name: 'a', kind: 'required', key: null, type: 'Int',
      doc:  'An a. One\nof:\n* `x`: An x.\n  * A y.\n\nAnd more.'
    });

    // With two paragraphs in an item, the list is not a tight one.
    expect(pageOf({ exports: [functionOf('f', { args: [arg] })] })).toContain(`\
<ul>
<li><p><code>a :: Int</code>: An a. One
of:</p>
<ul>
<li><code>x</code>: An x.
<ul>
<li>A y.</li>
</ul></li>
</ul>
<p>And more.</p></li>
</ul>
`);
  });

  test.each`
    fields                                                | expected
    ${{ resultType: null }}                               | ${'<strong>Returns:</strong> An r.'}
    ${{ resultType: 'Int' }}                              | ${'<strong>Returns</strong> <code>Int</code>: An r.'}
    ${{ resultType: 'Int', resultIsOptional: true }}      | ${'<strong>Returns</strong> <code>?Int</code>: An r.'}
  `('has the result with its type, $fields', ({ fields, expected }) => {
    expect(pageOf(
      { exports: [functionOf('f', { resultDoc: 'An r.', ...fields })] }))
      .toContain(`<p>${expected}</p>`);
  });

  test('has no arguments or result where none has a doc', () => {
    const html = pageOf({ exports: [functionOf('f', { args: [argOf(null)] })] });

    expect(html).not.toContain('Arguments:');
    expect(html).not.toContain('Returns');
    expect(html).not.toContain('Example:');
  });
});

describe('a constant\'s entry', () => {
  const entryOf = (fields) => pageOf({ exports: [constOf('X', fields)] })
    .replace(/^[^]*<h3 [^\n]*\n/, '');

  test('has the fields which its doc lists, and then the examples', () => {
    expect(entryOf({ doc: 'An X.\n\n* `a :: Int`: An a.\n\n```console\n$ x\n```' }))
      .toBe(`\
<pre><code>X :: Int
</code></pre>
<p>An X.</p>
<p><strong>Fields:</strong></p>
<ul>
<li><code>a :: Int</code>: An a.</li>
</ul>
<p><strong>Example:</strong></p>
<pre><code><span class="prompt">$ </span>x
</code></pre>
`);
  });

  test('has any other list as it is', () => {
    expect(entryOf({ doc: 'An X.\n\n* `a`: An a.' })).not.toContain('Fields:');
  });

  test('has a signature only where it has a guard', () => {
    expect(entryOf({ isOptional: true })).toContain('X :: ?Int\n');
    expect(entryOf({ type: null })).toBe('<p>A X. And more.</p>\n');
  });
});

describe('the entry of a constant of a class with a page', () => {
  /** The constant's doc, with an example. */
  const DOC = 'An x.\n\n```console\n$ x\n```';

  /**
   * Renders the page of a namespace which has one constant, `x`, of the class
   * `C` of another namespace.
   *
   * @param {Array<object>} methods The methods of `C`.
   * @param {object} [facts] The facts of `C` which differ.
   * @param {string} [doc] The constant's doc, by default `DOC`.
   * @returns {string} The page, as HTML.
   */
  const entryOf = (methods, facts = {}, doc = DOC) => render([
    namespaceOf({
      isSkeleton: true,
      classes:    [classOf('C', methods, { inherited: [], ...facts })]
    }),
    namespaceOf({
      name:       'm',
      sourcePath: 'src/m.flan',
      isSkeleton: true,
      exports:    [constOf('x', { type: 'C', doc })]
    })
  ]).htmlAt('core/m.html');

  test('lists the methods which the class defines, each a link', () => {
    const page     = 'core/n/C.html';
    const equality = `${page}#intra-type-equality-operators-x--y-and-x--y`;

    expect(entryOf(
      [functionOf('zap'), functionOf('get all'), functionOf('op ==')]))
      .toContain('<p>An x.</p>\n'
        + `<p><strong>Methods of <a href="${page}"><code>C</code></a>:</strong> `
        + `<a href="${equality}"><code>x == y</code></a>, `
        + `<a href="${equality}"><code>x != y</code></a>, `
        + `<a href="${page}#all"><code>.all</code></a>, `
        + `<a href="${page}#zap"><code>.zap()</code></a></p>\n`
        + '<p><strong>Example:</strong></p>\n');
  });

  test.each`
    what                                     | methods              | facts                    | doc
    ${'of a class which every program has'}  | ${[functionOf('f')]} | ${{ isInPrelude: true }} | ${'An x.'}
    ${'whose class defines no methods'}      | ${[]}                | ${{}}                    | ${'An x.'}
    ${'whose doc links to the class'}        | ${[functionOf('f')]} | ${{}}                    | ${'An x, as [C](./n/C.flan).'}
  `('has no list for one $what', ({ methods, facts, doc }) => {
    expect(entryOf(methods, facts, doc)).not.toContain('Methods of');
  });

  test('has the list where the doc links to a part of the class\'s page', () => {
    expect(entryOf([functionOf('f')], {}, 'An x, for [f](./n/C.flan#f).'))
      .toContain('Methods of');
  });
});

test('a namespace\'s doc may have sections, the references at the end', () => {
  const html = render([namespaceOf({
    doc: 'About n.\n\n## The tree\n\nA tree.\n\n## References\n\n* A book.',
    exports: [functionOf('f')]
  })]).htmlAt('core/n.html');

  expect([...html.matchAll(/<h2 id="([^"]*)"/g)].map(([, id]) => id))
    .toStrictEqual(['the-tree', 'summary', 'functions', 'references']);
  expect(html).toContain('<strong>On this page:</strong> '
    + '<a href="#the-tree">The tree</a>, ');
});

describe('the index', () => {
  test('lists the namespaces by scheme', () => {
    const pages = render(['core', 'sys'].map((scheme) => namespaceOf({
      scheme,
      sourcePath: `src/${scheme}/n.flan`,
      doc:        `About ${scheme}, see [it](#f). And more.`
    })));
    const html  = pages.htmlAt('core/index.html');

    expect(pages.docAt('core/index.html').sources).toStrictEqual(['src/flan-system']);
    expect(html).toMatch(
      /^<h1 id="reference">[^]*<a href="imports\.html">import sources<\/a>[^]*^<h2 id="core">[^]*^<li><a href="core\/n\.html">[^]*^<h2 id="sys">[^]*Internal:[^]*^<li><a href="sys\/n\.html">/m);
    expect(html).toContain('<code>core:n</code></a>: About core, see '
      + '<a href="core/n.html#f">it</a>.</li>');
  });

  test('names every class, as the namespace\'s page does', () => {
    const { htmlAt } = render([namespaceOf(
      { isSkeleton: true, classes: [classOf('b'), classOf('A'), classOf('Any')] })]);
    const linkTo     = (name) =>
      `<a href="core/n/${name}.html"><code>${name}</code></a>`;

    expect(htmlAt('core/index.html')).toContain(
      `<ul>\n<li>Classes: ${linkTo('A')}, ${linkTo('Any')}, ${linkTo('b')}</li>\n</ul>`);
    expect(htmlAt('core/n.html')).toContain('import n from core:n\n');
    expect(htmlAt('core/n.html')).not.toContain('id="summary"');
    expect(htmlAt('core/n.html')).toContain(
      `<h2 id="classes"><a href="#classes">Classes</a></h2>\n<ul>\n<li>${
        linkTo('A')}: A A.</li>\n<li>${linkTo('Any')}: A Any.</li>\n<li>${
        linkTo('b')}: A b.</li>\n</ul>\n`);
  });
});

test('pagesOf() has each page, by each thing it is made from', () => {
  const skeleton   = namespaceOf({
    sourcePath: 'src/skel/n.flan', isSkeleton: true, doc: null,
    classes:    [classOf('Any')]
  });
  const namespaces = [
    namespaceOf({ skeleton }),
    namespaceOf({ scheme: 'sys', sourcePath: 'src/m.flan' })
  ];
  const result     = ReferencePages.pagesOf(namespaces);
  const docs       = new ReferencePages(namespaces, () => null).render();

  expect([...result]).toStrictEqual([
    ['src/flan-system', 'core/index.html'],
    ['src/n.flan', 'core/n.html'],
    ['src/skel/n.flan', 'core/n.html'],
    ['src/n/Any.flan', 'core/n/Any.html'],
    ['src/m.flan', 'sys/n.html']
  ]);
  expect(docs.flatMap(({ page, sources }) =>
    sources.map((source) => [source, page]))).toStrictEqual([...result]);
});

test('`problems` has each in a doc comment once, at its file\'s line', () => {
  const doc = 'An X.\n\nOf `y\\`.` kind.';

  expect(render([namespaceOf({
    sourceText: `---\nA namespace.\n---\n\n---\n${doc}\n---\nexport const X = 1\n`,
    exports:    [constOf('X', { doc })]
  })]).problems.map((problem) => problem.split(': ')[0]))
    .toStrictEqual(['src/n.flan:8']);
});
