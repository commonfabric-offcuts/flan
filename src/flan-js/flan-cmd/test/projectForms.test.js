/**
 * Checks that a project acts the same whether its files hold texts or the ASTs
 * made from them, and wherever its directory is, over generated projects: what
 * each prints, which has the stacks, spans, locations, and messages of errors.
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Flan } from '@this/flan';
import { Program, Project } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { Utf8 } from '@this/util';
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
 * Runs a project.
 *
 * @param {ReadonlyMap<string, string>} files The texts of its files, by path.
 * @param {string} program The path to give to `flan`.
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>} What
 *   it did.
 */
async function run(files, program) {
  const { status, stdout, stderr } = await FLAN.run(
    [program], new Uint8Array(0),
    new Map([...files].map(([path, text]) => [path, Utf8.encode(text)])));

  return { status, stdout, stderr };
}

/**
 * Gets the projects to run: those generated ones whose program and modules are
 * all texts in `.flan` files, and each well-formed.
 *
 * @returns {Array<{ base: string, files: Map<string, string> }>} The path of
 *   each one's directory, with a `/` after it if it is not empty, and its
 *   files.
 */
function projects() {
  const result = [];

  for (const item of Generators.named('modules').items(1, 800)) {
    const all     = ProjectText.filesOf(Utf8.decode(item.bytes));
    const files   = new Map([...all].filter(([path]) => !path.endsWith('/')));
    const program = [...files.keys()][0];

    if (/(^|[/])project[.]flan$/.test(program)
        && [...files.keys()].every((path) => path.endsWith('.flan'))
        && !files.get(program)?.startsWith('fval1:')
        && !files.get(program)?.startsWith('project')) {
      result.push({ base: program.slice(0, -'project.flan'.length), files });
    }
  }

  return result;
}

/**
 * Makes the AST of each file of a project, so that each has the same path, and
 * the suffix `.flan` is that of an AST.
 *
 * @param {ReadonlyMap<string, string>} files The files.
 * @param {string} program The path of the program's.
 * @returns {?Map<string, string>} The files, or `null` if one is not
 *   well-formed.
 */
function astsOf(files, program) {
  try {
    return new Map([...files].map(([path, text]) => {
      if (path !== program) {
        return [path, Fval1Stringifier.stringify(
          FlanParser.parseModule(text, 'elsewhere'))];
      }

      const { imports, body, span, moduleExports } =
        FlanParser.parseProgram(text, 'elsewhere');

      return [path, `fval1:${Fval1Stringifier.stringify(
        Program.of([...imports], body, span, null, [],
          new Project(new Map([['.flan', 'flanAst']])), [...moduleExports]))}`];
    }));
  } catch {
    return null;
  }
}

/**
 * Takes the place in a source out of the location which a report begins with,
 * if it has one, leaving the source's path.
 *
 * @param {string} stderr The report.
 * @returns {string} The report without it.
 */
const withoutPlace = (stderr) =>
  stderr.replace(/^([^\s@]*?)(?:(?::\d+:\d+(?:-\d+(?::\d+)?)?)|(?:@\d+(?:[+]\d+)?)): /, '$1: ');

test('a project of ASTs acts as the one of texts does', async () => {
  let ran    = 0;
  let failed = 0;

  for (const { base, files } of projects()) {
    const program = `${base}project.flan`;
    const asts    = astsOf(files, program);

    if (asts === null) {
      continue;
    }

    const text = await run(files, program);
    const ast  = await run(asts, program);

    expect({ files, ...ast, stderr: withoutPlace(ast.stderr) })
      .toStrictEqual({ files, ...text, stderr: withoutPlace(text.stderr) });

    // It is by position in the one, and by line in the other.
    expect(ast.stderr).not.toMatch(/^[^\s@]*:\d+:\d+/);
    ran    += (text.stdout === '') ? 0 : 1;
    failed += ((text.stdout !== '') && (text.status !== 0)) ? 1 : 0;
  }

  expect(ran).toBeGreaterThan(25);
  expect(failed).toBeGreaterThan(5);
});

test('a project acts the same wherever it is', async () => {
  let ran = 0;

  for (const { base, files } of projects()) {
    const moved = new Map([...files].map(([path, text]) =>
      [`some/where-else/${path.slice(base.length)}`, text]));
    const here  = await run(files, `${base}project.flan`);
    const there = await run(moved, 'some/where-else/');

    // The errors of the loading have the paths of files, and nothing has run.
    if (here.stdout === '') {
      expect(there.stdout).toBe('');
    } else {
      expect(there).toStrictEqual(here);
      expect(here.stderr).not.toContain('.flan');
      ran++;
    }
  }

  expect(ran).toBeGreaterThan(25);
});

test('every location in the AST of a project\'s program is in the project', async () => {
  const ast = Fval1Parser.parseOne('#core.flan.ast.Program@1 { body: '
    + '#core.flan.ast.Block@1 { statements: [#core.flan.ast.Call@1 { '
    + 'target: #core.flan.ast.Literal@1 { value: [1] }, message: '
    + '#core.flan.ast.Message@1 { name: @nope, args: [] }, '
    + 'span: { path: "z", start: 3, length: 2 } }] } }');
  const text = `fval1:${Fval1Stringifier.stringify(ast)}`;

  expect((await run(new Map([['a/project.fval1', text]]), 'a')).stderr)
    .toMatch(/^project:project@3[+]2: /);
  expect((await run(new Map([['a/p.fval1', text]]), 'a/p.fval1')).stderr)
    .toMatch(/^z@3[+]2: /);
});
