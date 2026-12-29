/**
 * Counts the ASTs which are held as a project is loaded, by a function of
 * Node's which counts the objects of a class. That finds none of those which
 * are made in a context such as Jest runs a test in, so this counts them in a
 * process of its own.
 */

/** @type {*} Node's `process`, or `null` in a browser. */
const PROCESS = globalThis.process ?? null;

/** @type {string} What the process runs before a test's own code. */
const PRELUDE = `
  import { queryObjects } from 'node:v8';
  import { Program } from '@this/flan-ast';
  import { ImportSources, ProgramModules, Vat } from '@this/flan-exec';
  import { FlanParser } from '@this/flan-parse';

  const begin = (text) => new ProgramModules(new Vat(ImportSources.CORE),
    FlanParser.parseProgram(text, 'p'), true);
  const counts = [];
  const count  = () => {
    counts.push(queryObjects(Program, { format: 'count' }));
  };
`;

/**
 * Runs code which counts the ASTs held at some points.
 *
 * @param {string} code The code, which calls `begin(text)` to begin to load a
 *   program, assigned to `loaded`, and `count()` at each point.
 * @returns {Array<number>} How many there are at each.
 */
function countsOf(code) {
  const { spawnSync }      = PROCESS.getBuiltinModule('node:child_process');
  const { stderr, stdout } = spawnSync(PROCESS.execPath,
    [
      '--disable-warning=ExperimentalWarning', '--input-type=module', '--eval',
      `${PRELUDE}${code}\nconsole.log(JSON.stringify([counts, loaded.need]));`
    ],
    { cwd: import.meta.dirname, encoding: 'utf8' });

  expect(stderr).toBe('');

  const [counts, need] = JSON.parse(stdout);

  // All of it is loaded.
  expect(need).toBeNull();

  return counts;
}

describe('the loading of modules', () => {
  const testInNode = (PROCESS === null) ? test.skip : test;

  testInNode('holds no AST of a module whose imports are being loaded', () => {
    expect(countsOf(`
      const loaded = begin('import { x } from module:a; => x');
      count();
      loaded.addName('a', false, 'a.flan');
      loaded.addModule('a',
        'import { y } from module:b; export const x = y', 'flanCode');
      count();
      loaded.addName('b', false, 'b.flan');
      loaded.addModule('b', 'export const y = 1', 'flanCode');
      count();
    `)).toStrictEqual([1, 1, 1]);
  });

  testInNode('holds that of a module on the way to another until all is loaded', () => {
    expect(countsOf(`
      const loaded = begin('export module a; import { x } from project:a.b; '
        + 'import { y } from module:c; => [x, y]');
      count();
      loaded.addName('a', true, 'a/a.flan');
      loaded.addName('a.b', false, 'a/b.flan');
      loaded.addModule('a', 'export module b', 'flanCode');
      count();
      loaded.addModule('a.b', 'export const x = 1', 'flanCode');
      count();
      loaded.addName('c', false, 'c.flan');
      loaded.addModule('c', 'export const y = 1', 'flanCode');
      count();
    `)).toStrictEqual([1, 2, 2, 1]);
  });
});
