import { ExpectedFailures } from 'flan-tester/conformance/ExpectedFailures.js';

/** A suite of two case files, the first with the same command twice. */
const FILES = [
  {
    path:     'a/a-one.case.txt',
    commands: [{ text: 'flan 1' }, { text: 'flan 2' }, { text: 'flan 1' }]
  },
  { path: 'b/b-two.case.txt', commands: [{ text: 'flan 1' }] }
];

const [ONE, TWO, ONE_AGAIN] = ExpectedFailures.idsOf(FILES[0].commands);

const HEADER = '# The list.\n# More.\n\n';
const LIST   = `${HEADER}a/a-one.case.txt: flan 1 [${ONE}] needs x
a/a-one.case.txt: flan 1 [${ONE_AGAIN}] needs y
b/b-two.case.txt: flan 1 [${ONE}] needs z
`;

/**
 * Writes a list again with the reasons which it has.
 *
 * @param {ExpectedFailures} list The list.
 * @param {Array<object>} [files] The suite.
 * @returns {string} The text.
 */
const rewritten = (list, files = FILES) =>
  list.rewrite(files, (path, id) => list.reasonFor(path, id));

describe('idsOf()', () => {
  test('gives an id which depends on the text of the command alone', () => {
    const alone = ExpectedFailures.idsOf([{ text: 'flan 2' }]);

    expect(ONE).toMatch(/^[0-9a-f]{8}$/);
    expect(TWO).not.toBe(ONE);
    expect(alone).toStrictEqual([TWO]);
  });

  test('tells apart commands which are the same', () => {
    expect(ONE_AGAIN).toBe(`${ONE}.2`);
  });
});

describe('parse()', () => {
  test('gives the reason of each command listed', () => {
    const list = ExpectedFailures.parse(LIST);

    expect(list.reasonFor('a/a-one.case.txt', ONE)).toBe('needs x');
    expect(list.reasonFor('a/a-one.case.txt', ONE_AGAIN)).toBe('needs y');
    expect(list.reasonFor('a/a-one.case.txt', TWO)).toBeNull();
    expect(list.reasonFor('b/b-two.case.txt', ONE)).toBe('needs z');
  });

  test('takes a command with brackets and `#` in it', () => {
    const list = ExpectedFailures.parse(
      `a.txt: flan '[1, #a@1 {}] [00000000]' [${ONE}] needs [x]\n`);

    expect(list.reasonFor('a.txt', ONE)).toBe('needs [x]');
  });

  test.each`
    what                 | text                                         | message
    ${'has no reason'}   | ${`a.txt: flan 1 [${ONE}]`}                  | ${/^Line 1: expected/}
    ${'has no id'}       | ${'# x\na.txt: flan 1 needs x'}              | ${/^Line 2: expected/}
    ${'is there twice'}  | ${`a: 1 [${ONE}] x\na: 1 [${ONE}] y`}        | ${/^Line 2: .*listed twice/}
    ${'has a conflict'}  | ${`a: 1 [${ONE}] x\n<<<<<<< HEAD`}           | ${/^Line 2: unresolved conflict/}
  `('throws for an entry which $what', ({ text, message }) => {
    expect(() => ExpectedFailures.parse(text)).toThrow(message);
  });

  test('takes the entries of both sides of a conflict, if asked', () => {
    const list = ExpectedFailures.parse(`<<<<<<< HEAD
a: 1 [${ONE}] needs x
||||||| base
a: 2 [${TWO}] needs y
=======
a: 1 [${ONE}] needs z
>>>>>>> other
`, { withConflicts: true });

    expect(list.reasonFor('a', ONE)).toBe('needs x');
    expect(list.reasonFor('a', TWO)).toBe('needs y');
  });
});

describe('parse(), with `withoutReason`', () => {
  test('leaves out the entries with that reason alone', () => {
    const list = ExpectedFailures.parse(LIST, { withoutReason: 'needs x' });

    expect(list.reasonFor('a/a-one.case.txt', ONE)).toBeNull();
    expect(list.reasonFor('a/a-one.case.txt', ONE_AGAIN)).toBe('needs y');
  });
});

describe('unknownIn()', () => {
  test('gives `null` where the suite has every command', () => {
    expect(ExpectedFailures.parse(LIST).unknownIn(FILES)).toBeNull();
  });

  test('gives an entry whose command the suite does not have', () => {
    expect(ExpectedFailures.parse(LIST).unknownIn([FILES[0]]))
      .toBe(`b/b-two.case.txt [${ONE}]`);
  });
});

describe('rewrite()', () => {
  test('writes the same list where nothing has changed', () => {
    expect(rewritten(ExpectedFailures.parse(LIST))).toBe(LIST);
  });

  test('writes the same list where the case files have changed around the commands', () => {
    const files = [
      { path: FILES[0].path,
        commands: [{ text: 'flan 0' }, ...FILES[0].commands] },
      FILES[1]
    ];

    expect(rewritten(ExpectedFailures.parse(LIST), files)).toBe(LIST);
  });

  test('leaves out an entry whose command the suite does not have', () => {
    expect(rewritten(ExpectedFailures.parse(LIST), [FILES[0]]))
      .toBe(LIST.replace(/^b.*\n/m, ''));
  });

  test('puts entries in the order of the suite, after the header', () => {
    const list = ExpectedFailures.parse(HEADER);

    expect(list.rewrite(FILES, () => 'needs w').split('\n').map((l) => l.slice(0, 5)))
      .toStrictEqual(['# The', '# Mor', '', 'a/a-o', 'a/a-o', 'a/a-o', 'b/b-t', '']);
  });

  test('shows the start of a long command, on one line', () => {
    const files = [{ path: 'a', commands: [{ text: `flan \\\n  ${'x'.repeat(100)}` }] }];

    expect(ExpectedFailures.parse('').rewrite(files, () => 'needs w'))
      .toMatch(/^a: flan x{55}\.\.\. \[[0-9a-f]{8}\] needs w\n$/);
  });
});
