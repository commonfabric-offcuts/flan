/**
 * Checks what `flan --check` reports against what a run of the same program
 * does, over generated programs and projects and those of the conformance
 * suite; and against what is wrong with projects which are made with known
 * mistakes.
 */

import { Flan } from '@this/flan';
import { ProgramModules } from '@this/flan-exec';
import { Utf8 } from '@this/util';
import { CONFORMANCE_FILES } from 'flan-tester/conformance/generated/files.js';
import { GeneratorRandom } from 'flan-tester/diff/GeneratorRandom.js';
import { Generators } from 'flan-tester/diff/Generators.js';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { ProjectText } from 'flan-tester/diff/ProjectText.js';

import { FlanCmd } from '#x/FlanCmd';

/** @type {InProcessBuild} The `flan` to run. */
const FLAN = new InProcessBuild('flan', FlanCmd, 'flan');

beforeAll(async () => {
  await Flan.init();
});

/**
 * Runs `flan` with files.
 *
 * @param {Array<string>} args The arguments.
 * @param {ReadonlyMap<string, string>} files The texts of the files, by path.
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>} What
 *   it did.
 */
async function run(args, files) {
  const { status, stdout, stderr } = await FLAN.run(args, new Uint8Array(0),
    new Map([...files].map(([path, text]) => [path, Utf8.encode(text)])));

  return { status, stdout, stderr };
}

/**
 * Runs a program, and notes whether its evaluation begins, or that of a module.
 *
 * @param {string} path The program's path.
 * @param {ReadonlyMap<string, string>} files The texts of the files, by path.
 * @returns {Promise<{ status: number, stdout: string, stderr: string,
 *   isEvaluated: boolean }>} What it did.
 */
async function runNoting(path, files) {
  const { prototype }        = ProgramModules;
  const { evaluateElseNull } = prototype;
  let   isEvaluated          = false;

  prototype.evaluateElseNull = function () {
    isEvaluated = true;
    return evaluateElseNull.call(this);
  };

  try {
    return { ...await run([path], files), isEvaluated };
  } finally {
    prototype.evaluateElseNull = evaluateElseNull;
  }
}

/**
 * Checks what must be so of every program: with no report, a run begins to
 * evaluate it; and otherwise a run reports just the first, and evaluates
 * nothing.
 *
 * @param {ReadonlyMap<string, string>} files The texts of the files, by path,
 *   the program's first, or that of its directory.
 * @returns {Promise<Array<string>>} The reports.
 */
async function reportsOf(files) {
  const [path]  = [...files.keys()];
  const check   = await run(['--check', path], files);
  const ran     = await runNoting(path, files);
  const reports = check.stderr.split('\n').slice(0, -1);
  const about   = { files: [...files] };

  if (reports.length === 0) {
    expect({ ...about, ...check, isEvaluated: ran.isEvaluated }).toStrictEqual(
      { ...about, status: 0, stdout: '', stderr: '', isEvaluated: true });
  } else {
    expect({ ...about, ...check, ran }).toStrictEqual({
      ...about,
      status: 1,
      stdout: '',
      stderr: check.stderr,
      ran:    {
        status:      1,
        stdout:      '',
        stderr:      `${reports[0]}\n`,
        isEvaluated: false
      }
    });
    expect(new Set(reports).size).toBe(reports.length);
  }

  return reports;
}

/**
 * Checks many programs, some with no report, some with one, and some with more.
 *
 * @param {Iterable<ReadonlyMap<string, string>>} all The files of each.
 */
async function checkAll(all) {
  const counts = new Set();

  for (const files of all) {
    counts.add(Math.min((await reportsOf(files)).length, 2));
  }

  expect(counts).toStrictEqual(new Set([0, 1, 2]));
}

describe('a run reports the first problem, or evaluates the program', () => {
  test('of a generated project', async () => {
    await checkAll(Generators.named('modules').items(3, 300)
      .map(({ bytes }) => ProjectText.filesOf(Utf8.decode(bytes))));
  });

  test.each(['classes', 'control', 'guards', 'malformed-programs', 'projects'])(
    'of a generated program: %s', async (name) => {
      const items = Generators.named(name).items(3, 200);

      for (const { bytes } of items) {
        await reportsOf(new Map([['program.flan', Utf8.decode(bytes)]]));
      }
    });

  // Each file of a case is the project file in turn, with the rest as modules,
  // each at the path which its name has with a `/` for each `-`, as the cases
  // themselves have them.
  test('of the projects of the conformance suite', async () => {
    /** @type {Map<string, Map<string, string>>} */
    const cases = new Map();

    for (const { path, text } of CONFORMANCE_FILES) {
      const [, directory, name] =
        path.match(/^(flan[/]projects[/][^/]+)[/]([^/]+[.]flan)$/) ?? [];

      if (directory !== undefined) {
        const files = cases.get(directory) ?? new Map();

        cases.set(directory, files);
        files.set(name, /** @type {string} */ (text));
      }
    }

    const all = [...cases.values()].flatMap((files) =>
      [...files].map(([main, text]) => new Map([
        ['project.flan', text],
        ...[...files].filter(([name]) => name !== main).map(([name, other]) =>
          /** @type {[string, string]} */ ([name.replaceAll('-', '/'), other]))
      ])));

    await checkAll(all.map((files) => {
      // A file's path can't begin with another file's.
      const paths = [...files.keys()];

      return new Map([...files].filter(([one]) =>
        !paths.some((other) => one.startsWith(`${other}/`))));
    }));
  });
});

describe('every mistake is reported, once', () => {
  /**
   * @typedef {{ rank: number, text: string, report: string }} Mistake
   * A statement with a mistake; where its check comes among those of a file;
   * and what the report has after the path and the line. In both, `%` is for a
   * number of its own, which has two digits.
   */
  /** @type {ReadonlyArray<Mistake>} The mistakes which any file may have. */
  const MISTAKES = [
    { rank: 0, text: 'break', report: '1: Cannot use `break` outside a loop.' },
    {
      rank:   1,
      text:   'if (true) { throw 1; 2 }',
      report: '22: Unreachable statement: the statement before it cannot complete normally.'
    },
    {
      rank:   2,
      text:   '{ => % }',
      report: '6: Cannot use a `=>` statement in a block whose value is not used.'
    },
    {
      rank:   3,
      text:   '1.of%(void)',
      report: '8: Cannot use an expression which produces `void` as an argument.'
    },
    {
      rank:   4,
      text:   'new (class { const a% })()',
      report: '14: Instance variable `a%` has no initializer, and no constructor assigns it.'
    },
    {
      rank:   5,
      text:   'const s% = s%; s%',
      report: '13: Cannot use `s%` in its own declaration.'
    },
    {
      rank:   6,
      text:   'const u% = 1',
      report: '1: Unused variable `u%`: use it, or mark it `unused`.'
    },
    { rank: 7, text: '[n%, n%]', report: '2-4: Unbound variable: `n%`.' }
  ];

  /**
   * Makes a file with mistakes in it, each on a line of its own.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {string} path The file's path.
   * @param {Array<{ text: string, report: ?string }>} imports The lines at its
   *   top, and the reports of the imports, if any, each after the path.
   * @param {Array<string>} rest The lines at its end.
   * @returns {{ text: string, early: Array<string>, late: Array<string> }} The
   *   text; the reports which come before those of what it imports from; and
   *   those which come after.
   */
  function fileOf(random, path, imports, rest) {
    const lines = imports.map(({ text }) => text);
    const found = [];

    for (let i = random.below(6); i > 0; i--) {
      const { rank, text, report } = random.pick(MISTAKES);
      const own  = `${10 + found.length}`;
      const line = lines.push(text.replaceAll('%', own));

      found.push(
        { rank, at: `${path}:${line}:${report.replaceAll('%', own)}` });
    }

    return {
      text:  [...lines, ...rest].join('\n'),
      early: found.sort((a, b) => a.rank - b.rank).map(({ at }) => at),
      late:  imports.flatMap(({ report }) =>
        (report === null) ? [] : [`${path}:${report}`])
    };
  }

  test('in projects made of them', async () => {
    const random = new GeneratorRandom(1, 'check');
    const sizes  = new Set();

    for (let i = 0; i < 300; i++) {
      // The program and `a` import from `b`, which each may or may not have
      // the name which they import, or may not be well-formed.
      const isBroken = random.chance(0.3);
      const hasName  = random.chance(0.5);
      const importOf = (/** @type {number} */ line) => ({
        text:   'import { v: w } from module:b',
        report: (isBroken || hasName)
          ? null
          : `${line}:1-29: Cannot import \`v\` from \`module:b\`: it has no \`v\`.`
      });

      const project = fileOf(random, 'project.flan', [
        { text: 'import n from module:a', report: null }, importOf(2)
      ], ['n.x; w']);
      const a = fileOf(random, 'a.flan', [importOf(1)], ['export const x = w']);
      const b = fileOf(random, 'b.flan', [], [
        `export const ${hasName ? 'v' : 'other'} = 1`,
        ...(isBroken ? ['= 1'] : [])
      ]);
      const stray = fileOf(random, 'stray.flan', [], ['nope']);

      const files = new Map([
        ['project.flan', project.text], ['a.flan', a.text], ['b.flan', b.text],
        ['stray.flan', stray.text]
      ]);
      const expected = [
        ...project.early, ...a.early,
        ...(isBroken
          ? [`b.flan:${b.text.split('\n').length}:1: Unexpected token \`=\`; expected an expression.`]
          : b.early),
        ...a.late, ...project.late
      ];
      const reports = await reportsOf(files);

      sizes.add(reports.length);
      expect({ files, reports }).toStrictEqual({ files, reports: expected });
    }

    expect(sizes.size).toBeGreaterThan(10);
  });
});
