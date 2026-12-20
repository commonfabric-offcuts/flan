import { ReferenceFixture } from 'flan-tester/test/ReferenceFixture.js';

const { argOf, classOf, functionOf, namespaceOf, render } = ReferenceFixture;

/** The root class, with the methods which the other classes inherit. */
const ANY = classOf(
  'Any', [functionOf('hash'), functionOf('op =='), functionOf('get class')],
  { superclassName: null, isSealed: true, inherited: [] });

/**
 * Renders the page of the class `C`, in a namespace with `Any` and others.
 *
 * @param {Array<object>} classes The classes, one of which is `C`.
 * @returns {string} The page, as HTML.
 */
function pageOf(...classes) {
  return render([namespaceOf({ isSkeleton: true, classes: [ANY, ...classes] })])
    .htmlAt('core/n/C.html');
}

test('a class\'s page has the whole layout', () => {
  const index = argOf('i', 'required', 'Int');
  const base  = classOf('B', [functionOf('close')],
    { subclassNames: ['C'], isSealed: true });
  const cls   = classOf('C', [
    functionOf('zap', { doc: 'Doc of zap. And more.\n\n```console\n$ y\n```' }),
    functionOf('get Alpha'), functionOf('op []', { args: [index] })
  ], {
    superclassName:  'B',
    isConstructable: true,
    inherited:       [
      { className: 'B', methodNames: ['close'] },
      { className: 'Any', methodNames: ['hash', 'op ==', 'get class'] }
    ]
  }, {
    doc:       'A C, not a [B](./B.flan#close).\n\n```console\n$ x\n```',
    construct: functionOf('constructor', { args: [index], resultType: null })
  });

  expect(pageOf(cls, base)).toBe(`\
<h1 id="c"><a href="#c"><code>C</code></a></h1>
<pre><code>import { C } from core:n
</code></pre>
<p>A class of <a href="reference/core/n.html"><code>core:n</code></a>.</p>
<ul>
<li><strong>Superclass:</strong> <a href="reference/core/n/B.html"><code>B</code></a></li>
<li><strong>Subclasses:</strong> None. It is <code>final</code>.</li>
<li><strong>Constructor:</strong> <a href="#constructor"><code>new C(i)</code></a></li>
</ul>
<p>Source: built in, and declared for these docs by a <a href="file:src/n/C.flan">skeleton</a></p>
<p>A C, not a <a href="reference/core/n/B.html#close">B</a>.</p>
<pre><code><span class="prompt">$ </span>x
</code></pre>
<h2 id="summary"><a href="#summary">Summary</a></h2>
<ul>
<li><a href="#index-operator-xi"><code>x[i]</code></a>: Doc of op [].</li>
<li><a href="#alpha"><code>.Alpha</code></a>: Doc of get Alpha.</li>
<li><a href="#zap"><code>.zap()</code></a>: Doc of zap.</li>
</ul>
<p><strong>Inherited from <a href="reference/core/n/B.html"><code>B</code></a>:</strong> <a href="reference/core/n/B.html#close"><code>.close()</code></a></p>
<p><strong>Inherited from <a href="reference/core/n/Any.html"><code>Any</code></a>:</strong> <a href="reference/core/n/Any.html#intra-type-equality-operators-x--y-and-x--y"><code>x == y</code></a>, <a href="reference/core/n/Any.html#class"><code>.class</code></a>, <a href="reference/core/n/Any.html#hash"><code>.hash()</code></a></p>
<h2 id="constructor"><a href="#constructor">Constructor</a></h2>
<pre><code>new C(i :: Int)
</code></pre>
<p>Doc of constructor. And more.</p>
<p><strong>Arguments:</strong></p>
<ul>
<li><code>i :: Int</code>: Doc of i.</li>
</ul>
<h2 id="operators"><a href="#operators">Operators</a></h2>
<h3 id="index-operator-xi"><a href="#index-operator-xi">Index operator <code>x[i]</code></a></h3>
<pre><code>.&quot;op []&quot;(i :: Int) :: Int
</code></pre>
<p>Doc of op []. And more.</p>
<p><strong>Arguments:</strong></p>
<ul>
<li><code>i :: Int</code>: Doc of i.</li>
</ul>
<h2 id="methods"><a href="#methods">Methods</a></h2>
<h3 id="alpha"><a href="#alpha"><code>.Alpha</code></a></h3>
<pre><code>.Alpha :: Int
</code></pre>
<p>Doc of get Alpha. And more.</p>
<h3 id="zap"><a href="#zap"><code>.zap()</code></a></h3>
<pre><code>.zap() :: Int
</code></pre>
<p>Doc of zap. And more.</p>
<p><strong>Example:</strong></p>
<pre><code><span class="prompt">$ </span>y
</code></pre>
`);
});

test('a getter of a record has its fields, and a keyword is shortened', () => {
  const html = pageOf(classOf('C', [
    functionOf('f', { args: [argOf('k', 'optKeyword', 'Int', 'k')] }),
    functionOf('get x', { doc: 'An x.\n\n* `a :: Int`: An a.' })
  ]));

  expect(html).toContain('<a href="#f"><code>.f(:k?)</code></a>: ');
  expect(html).toContain('.x :: Int\n</code></pre>\n<p>An x.</p>\n'
    + '<p><strong>Fields:</strong></p>\n<ul>\n'
    + '<li><code>a :: Int</code>: An a.</li>\n</ul>\n');
});

test.each`
  name         | heading
  ${'op /'}    | ${'Division operator <code>x / y</code>'}
  ${'op =='}   | ${'Intra-type equality operators <code>x == y</code> and <code>x != y</code>'}
  ${'op <=>'}  | ${'Quaternary compare operators <code>x &lt;=&gt; y</code>, <code>x &lt; y</code>, and the like'}
  ${'get all'} | ${'<code>.all</code>'}
  ${'a b'}     | ${'<code>.&quot;a b&quot;()</code>'}
`('the entry of `$name` is headed by what it is called', ({ name, heading }) => {
  const html = pageOf(classOf('C', [functionOf(name)]));

  expect(/<h3 id="[^"]*"><a [^>]*>(.*)<\/a><\/h3>/.exec(html)?.[1])
    .toBe(heading);
});

test('a class whose doc has sections has them before its methods', () => {
  const doc  = 'A C.\n\n## Syntax\n\nIt is.\n\n### Strings\n\nThey are.'
    + '\n\n## References\n\n* A book.';
  const html = pageOf(classOf('C', [functionOf('zap')], {}, { doc }));
  const headings = [...html.matchAll(/<h([1-3]) id="([^"]*)"/g)]
    .map((m) => `${m[1]} ${m[2]}`);

  expect(headings).toStrictEqual([
    '1 c', '2 syntax', '3 strings', '2 summary', '2 methods', '3 zap',
    '2 references'
  ]);
  expect(html).toContain('<p>A C.</p>\n<p><strong>On this page:</strong> '
    + '<a href="#syntax">Syntax</a>, <a href="#summary">Summary</a>, '
    + '<a href="#methods">Methods</a>, <a href="#references">References</a></p>');
});

describe('what a class\'s page begins with', () => {
  const startOf = (facts) => pageOf(classOf('C', [], facts));

  test('is no import for a class of the prelude', () => {
    const html = startOf({ isInPrelude: true });

    expect(html).toContain('. Included in the '
      + '<a href="imports.html#the-universal-prelude">universal prelude</a>.');
    expect(html).not.toContain('<pre>');
  });

  test('is right for the root', () => {
    const html = startOf({
      superclassName: null, subclassNames: ['E', 'D'], isSealed: true,
      inherited: []
    });

    expect(html).toContain(
      '<strong>Superclass:</strong> None. Every class is under this one.');
    expect(html).toContain('<strong>Subclasses:</strong> '
      + '<a href="reference/core/n/D.html"><code>D</code></a>, '
      + '<a href="reference/core/n/E.html"><code>E</code></a>. It is sealed:');
  });

  test('is right for a class which a program can extend', () => {
    expect(startOf({ isExtendable: true, subclassNames: ['D'] })).toContain(
      '<code>D</code></a>. A class which a program defines can extend it.');
  });

  test('says that there is no constructor', () => {
    expect(startOf({})).toContain('<strong>Constructor:</strong> None. A use '
      + 'of <code>new C()</code> is an error.');
  });
});

test('a class with no methods has just what it inherits in its summary', () => {
  const html = pageOf(classOf('C'));

  expect(html).toContain(
    '<a href="#summary">Summary</a></h2>\n<p><strong>Inherited from ');
  expect(html).not.toContain('id="methods"');
});
