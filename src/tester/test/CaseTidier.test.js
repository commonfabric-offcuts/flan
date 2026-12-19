import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CaseTidier } from 'flan-tester/conformance/CaseTidier.js';

const encoder = new TextEncoder();
const values  = (t) => encoder.encode(`<${t.trim()}>`);

/** The path of the case that most tests tidy, as a single file. */
const PATH = 'a/a-1.case.txt';

/** The path of its case file when it is a directory. */
const DIRECTORY_PATH = 'a/a-1/main.case.txt';

/**
 * Makes a text of the given lines, each ended by a newline.
 *
 * @param {...string} lines The lines.
 * @returns {string} The text.
 */
function text(...lines) {
  return lines.map((line) => `${line}\n`).join('');
}

/**
 * Plans for one case, at {@link DIRECTORY_PATH} if it has files of its own, and
 * otherwise at {@link PATH}.
 *
 * @param {string} caseText The case file's text.
 * @param {object} [external] The case directory's files, as texts by name.
 * @returns {object} The `TidyPlan`.
 */
function planFor(caseText, external = {}) {
  const directoryFiles = Object.entries(external)
    .map(([name, t]) => ({ path: `a/a-1/${name}`, text: t }));
  const path           = (directoryFiles.length === 0) ? PATH : DIRECTORY_PATH;
  const plans          = CaseTidier.planAll(
    [{ path, text: caseText }, ...directoryFiles], values);

  expect(plans).toHaveLength(1);

  return plans[0];
}

/**
 * Checks that a plan has no problem, and that tidying what it makes moves
 * nothing.
 *
 * @param {object} plan The `TidyPlan`.
 */
function expectSettled(plan) {
  expect(plan.problem).toBeNull();

  const again = CaseTidier.planAll(
    [{ path: plan.tidyPath, text: plan.text }, ...plan.directoryFiles], values);

  expect(again).toHaveLength(1);
  expect(again[0].problem).toBeNull();
  expect(again[0].changes).toBe(false);
  expect(again[0].tidyPath).toBe(plan.tidyPath);
  expect(again[0].text).toBe(plan.text);
  expect(again[0].filesToWrite).toEqual([]);
  expect(again[0].pathsToRemove).toEqual([]);
}

describe('planAll()', () => {
  describe('which files move out', () => {
    test('moves every plain section of a case with a multi-line one', () => {
      const plan = planFor(text(
        '# Header.',
        '',
        'one.fval:',
        '1',
        '--',
        '',
        'two.fval:',
        '[',
        '  1',
        ']',
        '--',
        '',
        '$ fvi < one.fval',
        '1',
        '--'));

      expect(plan.movedOut).toEqual(['one.fval', 'two.fval']);
      expect(plan.movedIn).toEqual([]);
      expect(plan.filesToWrite).toEqual([
        { path: 'a/a-1/one.fval', text: '1\n' },
        { path: 'a/a-1/two.fval', text: '[\n  1\n]\n' },
        {
          path: DIRECTORY_PATH,
          text: text('# Header.', '', '$ fvi < one.fval', '1', '--')
        }
      ]);
      expect(plan.pathsToRemove).toEqual([]);
      expect(plan.path).toBe(PATH);
      expect(plan.tidyPath).toBe(DIRECTORY_PATH);
      expectSettled(plan);
    });

    test('leaves a case whose files are all one line alone', () => {
      const source = text(
        'one.fval:', '1', '--', '', 'two.fval:', '2', '--', '', '$ x', '--');
      const plan   = planFor(source);

      expect(plan.moves).toBe(false);
      expect(plan.text).toBe(source);
      expectSettled(plan);
    });

    test('leaves a case with no files alone', () => {
      const plan = planFor(text('$ fvi 1', '1', '--'));

      expect(plan.moves).toBe(false);
      expectSettled(plan);
    });

    test.each`
      what                     | section
      ${'no final newline'}    | ${['[', '1', '-- no-newline']}
      ${'nothing'}             | ${['--']}
      ${'a first blank line'}  | ${['', '1', '--']}
      ${'a last blank line'}   | ${['1', '', '--']}
      ${'a tab'}               | ${['[', '\t1', ']', '--']}
      ${'trailing whitespace'} | ${['[ ', '1]', '--']}
      ${'a control character'} | ${['[', '\x01', ']', '--']}
      ${'a byte-order mark'}   | ${['\ufeff[', ']', '--']}
    `('leaves a text with $what inline', ({ section }) => {
      const fragile = ['fragile.fval:', ...section];
      const alone   = planFor(text(...fragile, '', '$ x', '--'));
      const beside  = planFor(text(
        ...fragile, '', 'plain.fval:', '1', '2', '--', '', '$ x', '--'));

      expect(alone.moves).toBe(false);
      expectSettled(alone);
      expect(beside.movedOut).toEqual(['plain.fval']);
      expect(beside.text).toBe(text(...fragile, '', '$ x', '--'));
      expectSettled(beside);
    });

    test('does not count a fragile multi-line text against one-line files', () => {
      const plan = planFor(text(
        'bad.fval:', '[', '1', '-- no-newline', '',
        'one.fval:', '1', '--', '', '$ x', '--'));

      expect(plan.moves).toBe(false);
      expectSettled(plan);
    });

    test('leaves a `values` section inline, though its bytes are plain', () => {
      const plain  = () => encoder.encode('x\ny\n');
      const bytes  = ['b.txt: values', '"x\\ny\\n"', '--'];
      const planOf = (...lines) =>
        CaseTidier.planAll([{ path: PATH, text: text(...lines) }], plain)[0];
      const alone  = planOf(...bytes, '', '$ x', '--');
      const both   = planOf(
        ...bytes, '', 'p.flan:', '1', '2', '--', '', '$ x', '--');

      expect(alone.problem).toBeNull();
      expect(alone.moves).toBe(false);
      expect(both.movedOut).toEqual(['p.flan']);
      expect(both.text).toBe(text(...bytes, '', '$ x', '--'));
    });

    test('moves a one-line section to join a multi-line file outside', () => {
      const plan = planFor(
        text('one.fval:', '1', '--', '', '$ x', '--'),
        { 'two.fval': '1\n2\n' });

      expect(plan.movedOut).toEqual(['one.fval']);
      expect(plan.filesToWrite.map((f) => f.path))
        .toEqual(['a/a-1/one.fval', DIRECTORY_PATH]);
      expectSettled(plan);
    });

    test('keeps the reference of a command to a section which moves', () => {
      const plan  = planFor(text(
        'in.fval:', '[', '  1', ']', '--', '',
        '$ fvi < in.fval', '-- < in.fval'));
      const after = CaseFile.parse(
        plan.tidyPath, plan.text, values, [...plan.directoryFiles]);

      expect(plan.text).toBe(text('$ fvi < in.fval', '-- < in.fval'));
      expect(after.commands[0].stdoutReference).toBe('in.fval');
      expect(new TextDecoder().decode(after.commands[0].stdout))
        .toBe('[\n  1\n]\n');
      expectSettled(plan);
    });
  });

  describe('what is left around a cut', () => {
    const FILE    = ['f.fval:', '1', '2', '--'];
    const OTHER   = ['g.fval:', '3', '4', '--'];
    const COMMAND = ['$ x', '--'];

    test.each`
      where                                    | before                                                    | after
      ${'the start of the file'}               | ${[...FILE, '', ...COMMAND]}                              | ${COMMAND}
      ${'the start, after blank lines'}        | ${['', '', ...FILE, '', ...COMMAND]}                      | ${COMMAND}
      ${'the end of the file'}                 | ${[...COMMAND, '', ...FILE]}                              | ${COMMAND}
      ${'the end, before blank lines'}         | ${[...COMMAND, '', ...FILE, '', '']}                      | ${COMMAND}
      ${'a command and a command'}             | ${[...COMMAND, '', ...FILE, '', ...COMMAND]}              | ${[...COMMAND, '', ...COMMAND]}
      ${'neighbors with no blank lines'}       | ${[...COMMAND, ...FILE, ...COMMAND]}                      | ${[...COMMAND, ...COMMAND]}
      ${'more blank lines before'}             | ${[...COMMAND, '', '', ...FILE, '', ...COMMAND]}          | ${[...COMMAND, '', '', ...COMMAND]}
      ${'more blank lines after'}              | ${[...COMMAND, '', ...FILE, '', '', ...COMMAND]}          | ${[...COMMAND, '', '', ...COMMAND]}
      ${'a comment just above'}                | ${['# C.', ...FILE, '', ...COMMAND]}                      | ${['# C.', '', ...COMMAND]}
      ${'a comment above and one below'}       | ${['# C.', '', ...FILE, '', '# D.', ...COMMAND]}          | ${['# C.', '', '# D.', ...COMMAND]}
      ${'adjacent sections'}                   | ${['# C.', '', ...FILE, '', ...OTHER, '', ...COMMAND]}    | ${['# C.', '', ...COMMAND]}
      ${'adjacent sections, no blank lines'}   | ${['# C.', '', ...FILE, ...OTHER, '', ...COMMAND]}        | ${['# C.', '', ...COMMAND]}
      ${'sections with a comment in between'}  | ${[...FILE, '', '# C.', '', ...OTHER, '', ...COMMAND]}    | ${['# C.', '', ...COMMAND]}
      ${'blank lines which are not next to it'} | ${[...FILE, '', ...COMMAND, '', '', '', '# C.']}         | ${[...COMMAND, '', '', '', '# C.']}
    `('is right for $where', ({ before, after }) => {
      const plan = planFor(text(...before));

      expect(plan.text).toBe(text(...after));
      expectSettled(plan);
    });

    test('is right for a section which ends with `-- no-newline`', () => {
      const plan = planFor(text(
        '# H.', '', 'f.fval:', '1', '', '-- no-newline', '', '# C.', '',
        ...OTHER, '', ...COMMAND));

      expect(plan.movedOut).toEqual(['f.fval', 'g.fval']);
      expect(plan.directoryFiles[0].text).toBe('1\n');
      expect(plan.text).toBe(text('# H.', '', '# C.', '', ...COMMAND));
      expectSettled(plan);
    });

    test('keeps a missing newline at the end of the file', () => {
      const plan = planFor(text(...FILE, '', ...COMMAND).slice(0, -1));

      expect(plan.text).toBe('$ x\n--');
      expectSettled(plan);
    });

    test('takes nothing for a section inside another block', () => {
      const command = ['$ x', 'f.fval:', '1', '2', '--'];
      const plan    = planFor(text(...FILE, '', ...command));

      expect(plan.text).toBe(text(...command));
      expectSettled(plan);
    });
  });

  describe('which files move in', () => {
    test('moves all-one-line files in, after the header comment', () => {
      const plan = planFor(
        text('#', '# Header.', '#', '', '$ fvi < a.fval', '-- < b.fval'),
        { 'a.fval': '1\n', 'b.fval': '2\n' });

      expect(plan.movedIn).toEqual(['a.fval', 'b.fval']);
      expect(plan.movedOut).toEqual([]);
      expect(plan.directoryFiles).toEqual([]);
      expect(plan.pathsToRemove).toEqual(['a/a-1/a.fval', 'a/a-1/b.fval']);
      expect(plan.filesToWrite).toEqual([{
        path: DIRECTORY_PATH,
        text: text(
          '#', '# Header.', '#', '',
          'a.fval:', '1', '--', '',
          'b.fval:', '2', '--', '',
          '$ fvi < a.fval', '-- < b.fval')
      }]);
      expect(plan.path).toBe(DIRECTORY_PATH);
      expect(plan.tidyPath).toBe(PATH);
      expectSettled(plan);
    });

    test('moves files in at the top of a file with no header comment', () => {
      const plan = planFor(text('$ x', '--'), { 'a.fval': '1\n' });

      expect(plan.text).toBe(text('a.fval:', '1', '--', '', '$ x', '--'));
      expectSettled(plan);
    });

    test.each`
      what                                     | before                            | at
      ${'a comment just above a command'}      | ${['# C.', '$ x', '--']}          | ${0}
      ${'a comment just above a section'}      | ${['# C.', 'b.txt:', '--', '$ x', '--']} | ${0}
      ${'a header and a comment on a command'} | ${['# H.', '', '# C.', '$ x', '--']} | ${2}
    `('does not split $what', ({ before, at }) => {
      const plan = planFor(text(...before), { 'a.fval': '1\n' });

      expect(plan.text).toBe(text(
        ...before.slice(0, at), 'a.fval:', '1', '--', '', ...before.slice(at)));
      expectSettled(plan);
    });

    test('leaves a case with a multi-line file outside alone', () => {
      const plan =
        planFor(text('$ x', '--'), { 'a.fval': '1\n', 'b.fval': '1\n2\n' });

      expect(plan.moves).toBe(false);
      expectSettled(plan);
    });

    test('leaves a line which would end a section outside', () => {
      const plan = planFor(text('$ x', '--'), { 'a.txt': '--\n' });

      expect(plan.moves).toBe(false);
      expectSettled(plan);
    });
  });

  describe('a case directory with nothing but a case file', () => {
    const planAt = (path, caseText) =>
      CaseTidier.planAll([{ path, text: caseText }], values)[0];

    test('becomes a single file', () => {
      const source = text('# H.', '', 'f.fval:', '1', '--', '', '$ x', '--');
      const plan   = planAt(DIRECTORY_PATH, source);

      expect(plan.changes).toBe(true);
      expect(plan.moves).toBe(false);
      expect(plan.tidyPath).toBe(PATH);
      expect(plan.text).toBe(source);
      expect(plan.filesToWrite).toEqual([]);
      expectSettled(plan);
    });

    test('stays a directory if a file moves out', () => {
      const plan = planAt(
        DIRECTORY_PATH, text('f.fval:', '1', '2', '--', '$ x', '--'));

      expect(plan.movedOut).toEqual(['f.fval']);
      expect(plan.tidyPath).toBe(DIRECTORY_PATH);
      expectSettled(plan);
    });
  });

  describe('what a run which was cut short leaves', () => {
    test('moves out a section of which there is a copy outside', () => {
      const plan = planFor(
        text('f.fval:', '1', '2', '--', 'g.fval:', '3', '--', '$ x', '--'),
        { 'f.fval': '1\n2\n' });

      expect(plan.movedOut).toEqual(['f.fval', 'g.fval']);
      expect(plan.text).toBe(text('$ x', '--'));
      expectSettled(plan);
    });

    test('removes the copy outside of a section which belongs inline', () => {
      const source = text('f.fval:', '1', '--', '', '$ x', '--');
      const plan   = planFor(source, { 'f.fval': '1\n', 'g.fval': '2\n' });

      expect(plan.movedIn).toEqual(['g.fval', 'f.fval']);
      expect(plan.pathsToRemove).toEqual(['a/a-1/g.fval', 'a/a-1/f.fval']);
      expect(plan.text).toBe(text('g.fval:', '2', '--', '') + source);
      expectSettled(plan);
    });

    test('does not take a line in another block for a section', () => {
      const plan = planFor(
        text('$ x', 'f.fval:', '--', 'what?'), { 'f.fval': '1\n2\n' });

      expect(plan.problem).toContain(`${DIRECTORY_PATH}:4`);
    });

    test('does not take a fragile section for one which has been moved', () => {
      const plan = planFor(
        text('f.txt:', '1', '-- no-newline', '$ x', '--'), { 'f.txt': '1' });

      expect(plan.problem).toContain('f.txt');
      expect(plan.moves).toBe(false);
    });
  });

  describe('problems', () => {
    const BODY = ['1', '2', '--', '', '$ x', '--'];

    test.each`
      what                        | name           | external                  | problem
      ${'a name with no suffix'}  | ${'program'}   | ${{}}                     | ${'Cannot move `program`'}
      ${'a `README.md`'}          | ${'README.md'} | ${{}}                     | ${'Cannot move `README.md`'}
      ${'a name already outside'} | ${'p.flan'}    | ${{ 'p.flan': '1\n3\n' }} | ${'`p.flan`'}
    `('reports $what, and moves nothing', ({ name, external, problem }) => {
      const plan = planFor(text(`${name}:`, ...BODY), external);

      expect(plan.problem).toContain(`${plan.path}:1: `);
      expect(plan.problem).toContain(problem);
      expect(plan.changes).toBe(false);
      expect(plan.filesToWrite).toEqual([]);
      expect(plan.pathsToRemove).toEqual([]);
    });

    test.each`
      what                     | later
      ${'changes a file'}      | ${() => encoder.encode('other')}
      ${'cannot be parsed'}    | ${() => { throw new Error('No.'); }}
    `('reports a result which $what, and moves nothing', ({ later }) => {
      // The decoder stands in for a mistake in the plan: it treats the case
      // as it would become unlike the case as it stands.
      let   count   = 0;
      const decoder = () => {
        count++;
        return (count === 1) ? encoder.encode('first') : later();
      };
      const source  = text('b.txt: values', 'x', '--', 'p.flan:', ...BODY);
      const plans   =
        CaseTidier.planAll([{ path: PATH, text: source }], decoder);

      expect(count).toBe(2);
      expect(plans[0].problem).toContain(`${PATH}: Cannot tidy this case:`);
      expect(plans[0].moves).toBe(false);
      expect(plans[0].filesToWrite).toEqual([]);
    });

    test('allows a name that a directory may not have on what stays', () => {
      const plan = planFor(text('program:', '1', '--', '', '$ x', '--'));

      expect(plan.problem).toBeNull();
      expect(plan.moves).toBe(false);
    });

    test('reports a file outside which is not valid UTF-8', () => {
      const plans = CaseTidier.planAll([
        { path: DIRECTORY_PATH, text: text('$ x', '--') },
        { path: 'a/a-1/f.fval', text: null }
      ], values);

      expect(plans).toHaveLength(1);
      expect(plans[0].problem).toContain('a/a-1/f.fval');
      expect(plans[0].moves).toBe(false);
    });

    test('reports a temporary file which was left behind as just that', () => {
      const { temporaryPath } = planFor(text('f.fval:', ...BODY));
      const plans = CaseTidier.planAll([
        { path: temporaryPath, text: 'cut sho' },
        { path: DIRECTORY_PATH, text: text('f.fval:', ...BODY) }
      ], values);

      expect(plans.map((p) => p.path)).toEqual([temporaryPath, DIRECTORY_PATH]);
      expect(plans[0].problem).toContain(`${temporaryPath}: This is left from`);
      expect(plans[1].problem).toBeNull();

      // The suite reports it too, and never takes it for one of the case's.
      expect(CaseFile.isCaseFile(temporaryPath)).toBe(false);
      expect(CaseFile.isCaseDirectoryFile(temporaryPath)).toBe(false);
    });

    test('reports a malformed case, and still plans for the others', () => {
      const plans = CaseTidier.planAll([
        { path: 'a/a-1.case.txt', text: 'what?\n' },
        { path: 'a/a-2.case.txt', text: text('f.fval:', ...BODY) }
      ], values);

      expect(plans.map((p) => p.path)).toEqual(['a/a-1.case.txt', 'a/a-2.case.txt']);
      expect(plans[0].problem).toContain('a/a-1.case.txt:1');
      expect(plans[1].movedOut).toEqual(['f.fval']);
    });
  });

  describe('a case which is both a file and a directory', () => {
    test.each`
      what                 | path
      ${'a case file'}     | ${DIRECTORY_PATH}
      ${'some other file'} | ${'a/a-1/f.fval'}
    `('is reported, and not changed, when the directory has $what', ({ path }) => {
      const plans = CaseTidier.planAll([
        { path: PATH, text: text('$ x', '--') },
        { path, text: text('$ x', '--') }
      ], values);

      expect(plans.map((p) => p.path)).toEqual([PATH, path]);
      expect(plans.map((p) => p.changes)).toEqual([false, false]);
      expect(plans[0].problem).toContain(DIRECTORY_PATH);
      expect(plans[1].problem).toContain(DIRECTORY_PATH);
    });
  });

  describe('which cases it plans for', () => {
    const source = text('f.fval:', '1', '2', '--', '', '$ x', '--');

    test('leaves out the cases under `labs/`', () => {
      const plans = CaseTidier.planAll([
        { path: 'labs/a/a-1.case.txt', text: source },
        { path: 'x/labs/labs-1.case.txt', text: source }
      ], values);

      expect(plans.map((p) => p.path)).toEqual(['x/labs/labs-1.case.txt']);
    });

    test.each`
      what                  | path
      ${'a stray file'}     | ${'labs/a/stray.md'}
      ${'a file of a case'} | ${'labs/a/a-1/f.fval'}
    `('reports $what under `labs/`', ({ path }) => {
      const plans = CaseTidier.planAll([
        { path: 'labs/a/a-1/main.case.txt', text: text('$ x', '--') },
        { path: 'labs/a/a-2.case.txt', text: text('$ x', '--') },
        { path, text: '1\n2\n' }
      ], values);

      expect(plans.map((p) => p.problem)).toContainEqual(
        'labs/a/a-1/main.case.txt: A generated case must be a single file, with its files inline.');
      expect(plans.every((p) => p.problem?.startsWith('labs/a/'))).toBe(true);
      expect(plans).toHaveLength(path.endsWith('.md') ? 2 : 1);
    });

    test('restricts them to paths which contain the given text', () => {
      const plans = CaseTidier.planAll([
        { path: 'a/a-1.case.txt', text: source },
        { path: 'b/b-1.case.txt', text: source }
      ], values, 'b/');

      expect(plans.map((p) => p.path)).toEqual(['b/b-1.case.txt']);
    });

    test('takes the ending of a case file\'s path', () => {
      const plans = CaseTidier.planAll([
        { path: 'a/a-1.case.txt', text: source },
        { path: 'a/a-10.case.txt', text: source }
      ], values, 'a/a-1.');

      expect(plans.map((p) => p.name)).toEqual(['a/a-1']);
    });
  });
});

describe('differenceBetween()', () => {
  const BASE = ['f.txt:', 'x', '--', '$ a', 'out', '--', 'exit 1'];

  const parse = (lines) => CaseFile.parse(PATH, text(...lines), values);

  test('finds none between forms which differ by the sections which move', () => {
    const around  = (...lines) => ['# C.', '', ...lines, '$ a', '--'];
    const inside  = parse(around('f.txt:', 'x', '--', '', '# D.', ''));
    const outside = CaseFile.parse(DIRECTORY_PATH, text(...around('# D.', '')), values,
      [{ path: 'a/a-1/f.txt', text: 'x\n' }]);

    expect(CaseTidier.differenceBetween(inside, outside, ['f.txt'])).toBeNull();
    expect(CaseTidier.differenceBetween(outside, inside, [], ['f.txt']))
      .toBeNull();
  });

  test.each`
    what                        | lines
    ${'a comment less'}         | ${['# C.', '', '$ a', '--']}
    ${'a comment more'}         | ${['# C.', '', '# D.', '', '$ a', '--', '# E.']}
    ${'a comment\'s text'}      | ${['# C.', '', '# E.', '', '$ a', '--']}
    ${'the order of comments'}  | ${['# D.', '', '# C.', '', '$ a', '--']}
    ${'a blank line elsewhere'} | ${['# C.', '', '# D.', '$ a', '--']}
  `('finds a difference in $what', ({ lines }) => {
    const before = parse([
      'f.txt:', 'x', '--', '', '# C.', '', '# D.', '', '$ a', '--']);
    const after  = CaseFile.parse(DIRECTORY_PATH, text(...lines), values,
      [{ path: 'a/a-1/f.txt', text: 'x\n' }]);

    expect(CaseTidier.differenceBetween(before, after, ['f.txt']))
      .not.toBeNull();
  });

  test.each`
    what                     | problem                  | lines
    ${'a file name'}         | ${'the names'}           | ${['g.txt:', ...BASE.slice(1)]}
    ${'a file more'}         | ${'the names'}           | ${['g.txt:', '--', ...BASE]}
    ${'a file less'}         | ${'the names'}           | ${BASE.slice(3)}
    ${'a file\'s bytes'}     | ${'the bytes'}           | ${['f.txt:', 'y', ...BASE.slice(2)]}
    ${'a command more'}      | ${'the number'}          | ${[...BASE, '$ b', '--']}
    ${'a command\'s text'}   | ${'the command at line'} | ${[...BASE.slice(0, 3), '$ b', ...BASE.slice(4)]}
    ${'a command\'s stdout'} | ${'the command at line'} | ${[...BASE.slice(0, 4), 'x', '--', 'exit 1']}
    ${'a command\'s stderr'} | ${'the command at line'} | ${[...BASE.slice(0, 6), 'stderr:', 'x', '--', 'exit 1']}
    ${'a command\'s status'} | ${'the command at line'} | ${BASE.slice(0, 6)}
  `('finds a difference in $what', ({ problem, lines }) => {
    expect(CaseTidier.differenceBetween(parse(BASE), parse(lines)))
      .toContain(problem);
  });

  test.each`
    what        | before
    ${'stdout'} | ${[]}
    ${'stderr'} | ${['--', 'stderr:']}
  `('finds a difference in whether $what is a reference', ({ before }) => {
    const start     = ['f.txt:', 'x', '--', '$ a', ...before];
    const literal   = parse([...start, 'x', '--']);
    const reference = parse([...start, '-- < f.txt']);

    expect(CaseTidier.differenceBetween(literal, reference))
      .toContain('the command at line');
  });
});
