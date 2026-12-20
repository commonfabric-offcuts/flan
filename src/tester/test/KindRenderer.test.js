import { ReferenceArg } from 'flan-tester/reference/ReferenceArg.js';
import { ReferenceConst } from 'flan-tester/reference/ReferenceConst.js';
import { ReferenceFunction } from 'flan-tester/reference/ReferenceFunction.js';
import { ReferenceKind } from 'flan-tester/reference/ReferenceKind.js';
import { ReferenceNamespace } from 'flan-tester/reference/ReferenceNamespace.js';
import { ReferenceRenderer } from 'flan-tester/reference/ReferenceRenderer.js';

/**
 * Makes a method.
 *
 * @param {string} name Its name.
 * @param {Array<ReferenceArg>} [args] Its arguments.
 * @returns {ReferenceFunction} The method.
 */
function methodOf(name, args = []) {
  return new ReferenceFunction({
    name, args, resultType: 'Int', resultIsOptional: false,
    doc: `Doc of ${name}. See [x](#x).\n\n\`\`\`console\n$ ${name}\n\`\`\``,
    resultDoc: null
  });
}

/**
 * Renders the page of a namespace of constants.
 *
 * @param {Array<string>} names Their names.
 * @param {Array<ReferenceKind>} kinds The kinds among them.
 * @param {object} [fields] The namespace's fields which differ.
 * @returns {string} The page.
 */
function pageOf(names, kinds, fields = {}) {
  const namespace = new ReferenceNamespace({
    scheme: 'core', name: 'n', sourcePath: 'src/n.flan', doc: 'A namespace.',
    exports: names.map((name) => new ReferenceConst({
      name, type: 'Pickle', isOptional: false,
      doc: `A ${name}.\n\n\`\`\`console\n$ ${name}\n\`\`\``
    })),
    kinds, isSkeleton: true, ...fields
  });

  return new ReferenceRenderer([namespace], []).render()
    .get('docs/reference/core/n.md') ?? '';
}

test('a kind is in the summary, its constants\' entries, and a section', () => {
  const arg  = new ReferenceArg(
    { name: 'i', kind: 'required', key: null, type: 'Int', doc: 'An i.' });
  const kind = new ReferenceKind({
    constantNames: ['y', 'x'], doc: 'A kind, as [x](./n.flan#x).',
    methods:       [methodOf('zap', [arg]), methodOf('get all')]
  });
  const page = pageOf(['x', 'w', 'y'], [kind]);

  expect(page.slice(page.indexOf('## Summary'))).toBe(`\
## Summary

* [\`w\`](#w): A w.
* [\`x\`](#x): A x.
* [\`y\`](#y): A y.

**Methods of \`x\` and \`y\`:**

* [\`.all\`](#all-of-x-and-y): Doc of get all.
* [\`.zap(i)\`](#zap-of-x-and-y): Doc of zap.

## Constants

### \`w\`

\`\`\`
w :: Pickle
\`\`\`

A w.

**Example:**

\`\`\`console
$ w
\`\`\`

### \`x\`

\`\`\`
x :: Pickle
\`\`\`

A x.

**Methods:** [\`.all\`](#all-of-x-and-y), [\`.zap()\`](#zap-of-x-and-y)

**Example:**

\`\`\`console
$ x
\`\`\`

### \`y\`

\`\`\`
y :: Pickle
\`\`\`

A y.

**Methods:** [\`.all\`](#all-of-x-and-y), [\`.zap()\`](#zap-of-x-and-y)

**Example:**

\`\`\`console
$ y
\`\`\`

## Methods of \`x\` and \`y\`

A kind, as [x](#x).

### \`.all\` of \`x\` and \`y\`

\`\`\`
.all :: Int
\`\`\`

Doc of get all. See [x](#x).

**Example:**

\`\`\`console
$ get all
\`\`\`

### \`.zap()\` of \`x\` and \`y\`

\`\`\`
.zap(i :: Int) :: Int
\`\`\`

Doc of zap. See [x](#x).

**Arguments:**

* \`i :: Int\`: An i.

**Example:**

\`\`\`console
$ zap
\`\`\`
`);
});

test('the kinds are in the order of their first constants', () => {
  const kindOf = (...constantNames) => new ReferenceKind(
    { constantNames, doc: 'A kind.', methods: [methodOf('f')] });
  const page   = pageOf(['a', 'b', 'c', 'd'],
    [kindOf('d'), kindOf('c', 'b'), kindOf('a')]);

  expect([...page.matchAll(/^## Methods of (.*)$/gm)].map((m) => m[1]))
    .toStrictEqual(['`a`', '`b` and `c`', '`d`']);
  expect(page).toContain('**Methods:** [`.f()`](#f-of-b-and-c)');
  expect(page).toContain('### `.f()` of `b` and `c`');
});

test('a kind may be of the skeleton beside a module', () => {
  const skeleton = new ReferenceNamespace({
    scheme: 'core', name: 'n', sourcePath: 'src/s/n.flan', doc: '',
    exports: [new ReferenceConst(
      { name: 'k', type: 'Pickle', isOptional: false, doc: 'A k.' })],
    kinds: [new ReferenceKind({
      constantNames: ['k'], doc: 'See [z](./z.md).', methods: [methodOf('f')]
    })],
    isSkeleton: true
  });
  const page     = pageOf(['a'], [], { skeleton, isSkeleton: false });

  expect(page).toContain('## Methods of `k`\n\nSee [z](../../../src/s/z.md).');
});
