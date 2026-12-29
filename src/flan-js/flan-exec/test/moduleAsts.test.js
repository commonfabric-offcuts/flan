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
  import { IotaFactory } from '@this/data-model';
  import {
    ImportSources, PreparedExpression, ProgramModules, Vat, VatMaker
  } from '@this/flan-exec';
  import { FlanParser } from '@this/flan-parse';

  const begin = (text) => new ProgramModules(new Vat(ImportSources.CORE),
    FlanParser.parseProgram(text, 'p'), true);
  const counts = [];
  const count  = (cls = Program) => {
    counts.push(queryObjects(cls, { format: 'count' }));
  };
`;

/**
 * Runs code which counts the ASTs held at some points.
 *
 * @param {string} code The code, which calls `begin(text)` to begin to load a
 *   program, assigned to `loaded`, and `count()` at each point, or `count(cls)`
 *   for the objects of another class.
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

  testInNode('holds none of a module once an addition to a vat is done', () => {
    const [none, ofPlain, ofBoth, afterInit] = countsOf(`
      const iotas   = new IotaFactory();
      const loaded  = { need: null };
      const add     = (program, modules) => {
        const handle = VatMaker.STANDARD.make(null, iotas);
        const loader = handle.loader();
        loader.addProgram(FlanParser.parseProgram(program), null);
        for (const [name, kind, text] of modules) {
          loader.addName(name, kind, null, null);
        }
        for (const [name, kind, text] of modules) {
          loader.addModule(name, FlanParser.parseModule(text), null);
        }
        return handle;
      };
      count();
      const plain = add('=> 1', []);
      count();
      // The first of these is only on the way to the second.
      const other = add('export module a; import { x } from project:a.b; => x', [
        ['a', 'directory', 'export module b; export const y = 1'],
        ['a.b', 'file', 'export const x = 1']
      ]);
      count();
      plain.init([], null, iotas);
      other.init([], null, iotas);
      count();
    `);

    expect(none).toBe(0);
    // Each has what there is of its program, until it is initialized.
    expect(ofPlain).toBeGreaterThan(0);
    expect(ofBoth).toBe(2 * ofPlain);
    expect(afterInit).toBe(0);
  });

  testInNode('holds nothing of the code of a vat which is evaluated', () => {
    const [before, loadedCount, after, asts] = countsOf(`
      const iotas  = new IotaFactory();
      const loaded = { need: null };
      const handle = VatMaker.STANDARD.make(null, iotas);
      // This is a function so that nothing here holds what it parses.
      const add    = () => {
        const loader = handle.loader();
        loader.addProgram(
          FlanParser.parseProgram('import { x } from module:a; => x'), null);
        loader.addModule(
          'a', FlanParser.parseModule('export const x = 1'), null);
      };
      count(PreparedExpression);
      add();
      count(PreparedExpression);
      handle.init([], null, iotas);
      count(PreparedExpression);
      count();
    `);

    // One for the program, and one for the module.
    expect(loadedCount - before).toBe(2);
    expect(after).toBe(before);
    expect(asts).toBe(0);
  });
});
