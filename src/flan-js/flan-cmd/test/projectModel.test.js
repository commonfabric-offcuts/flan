/**
 * Compares which module an import leads to with what a small model has for it,
 * for every name there could be in each of many small projects.
 */

import { Flan } from '@this/flan';
import { GeneratorRandom } from 'flan-tester/diff/GeneratorRandom.js';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { ProjectModel } from 'flan-tester/unit/ProjectModel.js';

import { FlanCmd } from '#x/FlanCmd';

/** @type {ReadonlyArray<string>} The names there may be for a part of a name. */
const PARTS = Object.freeze(['a', 'b', 'project']);

/** @type {ReadonlyArray<string>} Every name of up to three of those. */
const NAMES = Object.freeze(PARTS.flatMap((x) =>
  [x, ...PARTS.flatMap((y) =>
    [`${x}.${y}`, ...PARTS.map((z) => `${x}.${y}.${z}`)])]));

/**
 * @type {ReadonlyArray<[RegExp, string]>} The message for each thing which can
 * be wrong, and what the model has for that.
 */
const PROBLEMS = Object.freeze([
  [/ is the project file, and not a module[.]$/, '(project file)'],
  [/ would be a second name for the module /, '(second name)'],
  [/: there are both a file and a directory for one name: /, '(both)'],
  [/: there is no `/, '(absent)'],
  [/ is the directory of another project, as it has a /, '(other project)'],
  [/ is a single file, with no modules in it[.]$/, '(below a file)'],
  [/: that is a directory with no file of its own name, /, '(directory)']
]);

/** @type {InProcessBuild} The `flan` to run. */
const FLAN = new InProcessBuild('flan', FlanCmd, 'flan');

/** @type {TextEncoder} Encoder of the files. */
const ENCODER = new TextEncoder();

beforeAll(async () => {
  await Flan.init();
});

/**
 * Picks the paths of a project's modules.
 *
 * @param {GeneratorRandom} random The random source.
 * @returns {Array<string>} The paths, from the project's directory.
 */
function pathsOf(random) {
  const result = NAMES.filter((name) => !name.startsWith('project'))
    .filter(() => random.chance(0.3))
    .map((name) => `${name.replaceAll('.', '/')}${
      random.chance(0.9) ? '.flan' : '/'}`)
    .filter((path) => !path.endsWith('/project/'));

  // Most projects have few others in them.
  return result.filter((path) =>
    !path.endsWith('/project.flan') || random.chance(0.2));
}

/**
 * Runs a project's program.
 *
 * @param {Array<string>} paths The paths of the project's modules, each of
 *   which exports its path, but for the importer.
 * @param {string} importer The path of the file which has the import, the
 *   program's or a module's.
 * @param {string} source The source which it is from.
 * @param {string} route The source which leads to the importer, if that is a
 *   module.
 * @returns {Promise<string>} The path which the import gives, or what is wrong.
 */
async function resultOf(paths, importer, source, route) {
  const files = new Map(paths.map((path) =>
    [path, path.endsWith('/') ? '' : `export const v = "${path}"`]));

  files.set('project.flan',
    `import { v } from ${route}\nstdout.printStr(v)`);
  files.set(importer, (importer === 'project.flan')
    ? `import { v } from ${source}\nstdout.printStr(v)`
    : `import { v: w } from ${source}\nexport const v = w`);

  const { status, stdout, stderr } = await FLAN.run(
    ['project.flan'], new Uint8Array(0),
    new Map([...files].map(([path, text]) => [path, ENCODER.encode(text)])));

  if (status === 0) {
    return stdout;
  }

  return PROBLEMS.find(([regex]) => regex.test(stderr.trimEnd()))?.[1] ?? stderr;
}

test('an import leads to what the model has for it', async () => {
  const random = new GeneratorRandom(1, 'projectModel');
  const seen   = new Set();

  for (let i = 0; i < 150; i++) {
    const paths = pathsOf(random);
    const model = new ProjectModel(['project.flan', ...paths]);

    // What each file which can be reached imports, by every name.
    const importers = [['project.flan', '']];

    for (const name of NAMES) {
      const source = `project:${name}`;
      const module = model.resultOf(source, 'project.flan');

      if (!module.startsWith('(')) {
        importers.push([module, source]);
      }
    }

    for (const [importer, route] of importers) {
      for (const name of NAMES.filter(() => random.chance(0.3))) {
        const source   = `${random.pick(['project', 'this'])}:${name}`;
        const expected = model.resultOf(source, importer);

        // One which imports itself is a cycle, which the model does not have.
        if (expected !== importer) {
          const got = await resultOf(paths, importer, source, route);

          seen.add(got.replace(/^[^(].*/, 'a module'));
          expect({ paths, importer, source, result: got })
            .toStrictEqual({ paths, importer, source, result: expected });
        }
      }
    }
  }

  expect(seen.size).toBe(PROBLEMS.length + 1);
});
