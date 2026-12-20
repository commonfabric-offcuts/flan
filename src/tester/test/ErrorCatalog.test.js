import { ErrorCatalog } from 'flan-tester/site/ErrorCatalog.js';

/** A catalog of two problems, which stands in for the library's. */
const CATALOG = {
  names:    () => ['Big', 'Small'],
  fieldsOf: (name) => ((name === 'Big')
    ? [
      { name: 'limit', opt: false, kind: 'int' },
      { name: 'span', opt: true, kind: 'span' }
    ]
    : []),
  tagOf:    (name) => `core.problem.${name}@1`,
  endsRun:  (name) => (name === 'Big')
};

/** The docs of the two problems. */
const DOCS = {
  docOf:       (name) => ({ Big: 'Too big, past [a limit](./limits.md).', Small: 'Too small.' })[name] ?? null,
  templatesOf: (name) => ((name === 'Big')
    ? ['Over <limit>.', 'Way `over`.']
    : ['Under.'])
};

/** The text of `ProblemDocs.js`, in which each problem's docs begin. */
const SOURCE = [
  'const entries = [', "  ['Big', {", "    doc: 'x'", '  }],', "  ['Small', {",
  "    doc: 'y'", '  }]', '];'
].join('\n');

/** The page, with the paragraph which links to the entries on the site. */
const PAGE = [
  '## Catalog', '', 'Before.', '',
  `The entries are [on the site](${ErrorCatalog.URL}), made`, 'from the code.',
  '', '## After', ''
].join('\n');

const catalog = new ErrorCatalog(CATALOG, DOCS, SOURCE);

describe('entries', () => {
  test('has one for each problem, with its docs\' line', () => {
    expect(catalog.entries.map(({ name, line }) => [name, line]))
      .toStrictEqual([['Big', 2], ['Small', 5]]);
    expect(catalog.problems).toStrictEqual([]);
  });

  test('has the text of each', () => {
    expect(catalog.entries[0].text).toBe([
      '#### Big', '',
      'Problem: `core.problem.Big@1 { limit :: Int, span :: ?Span }`.', '',
      '* `Over <limit>.`', '* ``Way `over`.``', '',
      'Too big, past [a limit](./limits.md).', '',
      'It ends the run (see [errors which end the run](#errors-which-end-the-run)).'
    ].join('\n'));
    expect(catalog.entries[1].text).toBe([
      '#### Small', '', 'Problem: `core.problem.Small@1 {}`.', '',
      '* `Under.`', '', 'Too small.'
    ].join('\n'));
  });

  test('wraps the text at 80 columns, but within a field\'s type', () => {
    const long = new ErrorCatalog({
      ...CATALOG,
      names:    () => ['Big'],
      fieldsOf: () => ['first', 'second', 'third', 'fourth', 'fifth']
        .map((name) => ({ name, opt: true, kind: 'symbols' }))
    }, DOCS, SOURCE);

    expect(long.entries[0].text.split('\n').slice(2, 4)).toStrictEqual([
      'Problem: `core.problem.Big@1 { first :: ?[...Symbol], second :: ?[...Symbol],',
      'third :: ?[...Symbol], fourth :: ?[...Symbol], fifth :: ?[...Symbol] }`.'
    ]);
  });
});

test('problems has each problem with no description', () => {
  const docs = { ...DOCS, docOf: (name) => ((name === 'Small') ? ' ' : 'Yes.') };

  expect(new ErrorCatalog(CATALOG, docs, SOURCE).problems).toStrictEqual(
    [`${ErrorCatalog.SOURCE}: \`Small\`: The problem has no description.`]);
});

describe('pageOf()', () => {
  const { text, placeOf } = catalog.pageOf(PAGE);
  const lines             = text.split('\n');

  test('has the entries in place of the paragraph', () => {
    expect(lines.slice(0, 4)).toStrictEqual(['## Catalog', '', 'Before.', '']);
    expect(lines[4]).toBe('#### Big');
    expect(lines.slice(-4)).toStrictEqual(['Too small.', '', '## After', '']);
    expect(text).not.toContain(ErrorCatalog.URL);
  });

  test('has the place of each line, in the page or in the code', () => {
    const smallAt = lines.indexOf('#### Small') + 1;

    expect(placeOf(3)).toBe(`${ErrorCatalog.PAGE}:3`);
    expect(placeOf(5)).toBe(`${ErrorCatalog.SOURCE}:2: \`Big\``);
    expect(placeOf(smallAt + 6)).toBe(`${ErrorCatalog.SOURCE}:5: \`Small\``);
    expect(placeOf(lines.indexOf('## After') + 1))
      .toBe(`${ErrorCatalog.PAGE}:8`);
  });

  test.each`
    what                   | page
    ${'no such paragraph'} | ${'## Catalog\n\nBefore.\n'}
    ${'two'}               | ${`${PAGE}\n${PAGE}`}
  `('is an error for a page with $what', ({ page }) => {
    expect(() => catalog.pageOf(page))
      .toThrow(/^docs\/manual\/flan\/errors\.md: Expected one paragraph /);
  });
});
