/**
 * Compares which module an import leads to, and which modules can be exported,
 * with what a small model has for them, for the names there could be in each of
 * many small projects. Each is loaded by `flan`, and, for some of the imports,
 * also in two other ways, each by a program which `flan` runs: one gives the
 * project's code to a vat by its loader, and one makes a vat of the project's
 * path.
 */

import { Flan } from '@this/flan';
import { Utf8 } from '@this/util';
import { CONFORMANCE_FILES } from 'flan-tester/conformance/generated/files.js';
import { GeneratorRandom } from 'flan-tester/diff/GeneratorRandom.js';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { ProjectModel } from 'flan-tester/unit/ProjectModel.js';

import { FlanCmd } from '#x/FlanCmd';

/** @type {string} The path of the project file. */
const PROJECT_FILE = 'project.flan';

/**
 * @type {ReadonlyArray<[string, Uint8Array]>} The programs which run a project
 * in a vat, by the loader and by the path, each with its own path. No name of a
 * module leads to one.
 */
const OTHER_WAYS = Object.freeze([
  ['load.flan', 'cli/flan/flan-vatLoader/load.flan'],
  ['make.flan', 'cli/flan/flan-vatPaths/make.flan']
].map(([name, file]) => {
  const { text } = /** @type {{ text: string }} */ (
    CONFORMANCE_FILES.find(({ path }) => path === file));

  return /** @type {[string, Uint8Array]} */ ([name, Utf8.encode(text)]);
}));

/**
 * @type {number} How many of the imports tried in a project there are for each
 * one which is also loaded in the other ways. Those take much longer.
 */
const LOADING_INTERVAL = 8;

/** @type {ReadonlyArray<string>} What there may be for a part of a name. */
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
  [/: there is no `.* or directory `.*`[.]$/, '(absent)'],
  [/ is the directory of another project, as it has a /, '(other project)'],
  [/ does not export the module /, '(private)'],
  [/ is not a module, so what is in it is private to /, '(private)'],
  [/ is the file `.*`, with no modules in it[.]$/, '(below a file)'],
  [/: there is no `.*`, so the directory `.*` is not a module[.]$/,
    '(directory)']
]);

/** @type {InProcessBuild} The `flan` to run. */
const FLAN = new InProcessBuild('flan', FlanCmd, 'flan');

beforeAll(async () => {
  await Flan.init();
});

/**
 * Picks the paths of a project's files.
 *
 * @param {GeneratorRandom} random The random source.
 * @returns {Array<string>} The paths, from the project's directory, the first
 *   of which is the project file.
 */
function pathsOf(random) {
  const result = NAMES.filter((name) => !name.startsWith('project'))
    .filter(() => random.chance(0.3))
    .map((name) => `${name.replaceAll('.', '/')}${
      random.chance(0.9) ? '.flan' : '/'}`);

  // Most projects have few others in them.
  return [PROJECT_FILE, ...result.filter((path) =>
    !/[/]project([.]flan|[/])$/.test(path) || random.chance(0.2))];
}

/**
 * Indicates whether a file is one which can export modules: the project file,
 * or that of a directory module.
 *
 * @param {string} path The file's path.
 * @returns {boolean} Whether it is.
 */
const canExport = (path) =>
  (path === PROJECT_FILE) || /(^|[/])(\w+)[/]\2[.]flan$/.test(path);

/**
 * Picks the modules which each file of a project exports, all of which there
 * are.
 *
 * @param {GeneratorRandom} random The random source.
 * @param {Array<string>} paths The paths of the project's files.
 * @returns {Map<string, Array<string>>} The names of the modules, by the file's
 *   path.
 */
function exportsOf(random, paths) {
  const model = new ProjectModel(paths);

  return new Map(paths.filter(canExport).map((path) => [
    path,
    PARTS.filter((name) =>
      !model.exportOf(name, path).startsWith('(') && random.chance(0.7))
  ]));
}

/**
 * Runs a project.
 *
 * @param {Array<string>} paths The paths of the project's files.
 * @param {ReadonlyMap<string, ReadonlyArray<string>>} exports The names of the
 *   modules which each file exports, by its path.
 * @param {ReadonlyMap<string, string>} imports The source which each file
 *   imports from, by its path. A file which does not import anything has its
 *   own path as its value, and any other has the value of what it imports. The
 *   program prints its own.
 * @param {boolean} inVat Whether to load the project in the other ways too,
 *   which must do the same.
 * @returns {Promise<string>} What the program prints, or what is wrong, as the
 *   model has it, and after that how else to import a module which is private,
 *   if the message says.
 */
async function resultOf(paths, exports, imports, inVat) {
  const textOf = (/** @type {string} */ path) => {
    const source = imports.get(path);
    const lines  = (exports.get(path) ?? []).map((n) => `export module ${n}`);
    const value  = (source === undefined) ? `"${path}"` : 'w';

    return [
      ...lines,
      ...((source === undefined) ? [] : [`import { v: w } from ${source}`]),
      (path === PROJECT_FILE)
        ? `stdout.printStr(${value})`
        : `export const v = ${value}`
    ].join('\n');
  };

  /** @type {Array<[string, Uint8Array]>} */
  const files  = paths.map((path) =>
    [path, Utf8.encode(path.endsWith('/') ? '' : textOf(path))]);
  const run    = async (/** @type {Array<string>} */ ...args) => {
    const { status, stdout, stderr } = await FLAN.run(
      args, new Uint8Array(0), new Map([...files, ...OTHER_WAYS]));

    // A plain object, whose every part a comparison sees.
    return { status, stdout, stderr };
  };
  const result = await run(PROJECT_FILE);

  if (inVat) {
    for (const [program] of OTHER_WAYS) {
      expect(await run(program, PROJECT_FILE)).toStrictEqual(result);
    }
  }

  const { status, stdout, stderr } = result;

  if (status === 0) {
    return stdout;
  }

  const found = PROBLEMS.find(([regex]) => regex.test(stderr.trimEnd()));
  const hint  = stderr.match(/; from here, use `(.*)`[.]\n$/);

  return (found === undefined)
    ? stderr
    : `${found[1]}${(hint === null) ? '' : ` ${hint[1]}`}`;
}

/**
 * Gets what the model has for an import, with how else to import a module which
 * is private, if it can be. That is not said where it depends on what a module
 * exports which has not been read.
 *
 * @param {ProjectModel} model The model.
 * @param {ReadonlyArray<string>} paths The paths of the project's files.
 * @param {string} importer The path of the file which has the import.
 * @param {string} route The source which the program imports that file from, or
 *   `''` for the program itself.
 * @param {string} source The source which it is from.
 * @returns {string} The path of the module, or what is wrong.
 */
function expectedOf(model, paths, importer, route, source) {
  const result = model.resultOf(source, importer);

  if (result !== '(private)') {
    return result;
  }

  const partsOf = (/** @type {string} */ path) =>
    path.split('/').filter((part) => part !== '');

  const [scheme, name] = source.split(':');
  const module = partsOf(model.moduleOf(importer));
  const start  = {
    module,
    this: importer.split('/').slice(0, -1)
  }[scheme] ?? [];
  const whole  = [...start, ...name.split('.')];
  const other  = `module:${whole.slice(module.length).join('.')}`;
  const found  = model.resultOf(other, importer);

  // The files of the directory modules in which a name is, and below which it
  // is, given how many parts of it are of the directory which it begins from.
  const onTheWay = (/** @type {Array<string>} */ parts, count = 0) =>
    parts.slice(count, -1)
      .map((part, i) =>
        `${parts.slice(0, count + i + 1).join('/')}/${part}.flan`)
      .filter((path) => paths.includes(path));
  const isRead   = new Set(
    [importer, ...onTheWay((route.split(':')[1] ?? '').split('.'))]);

  // There is no use in one which leads to the importer itself.
  return ((whole.length > module.length)
      && module.every((part, i) => part === whole[i])
      && onTheWay(whole, module.length).every((path) => isRead.has(path))
      && !found.startsWith('(') && (found !== importer))
    ? `(private) ${other}`
    : '(private)';
}

test('an import leads to what the model has for it', async () => {
  const random = new GeneratorRandom(1, 'projectModel');
  const seen   = new Set();

  for (let i = 0; i < 250; i++) {
    const paths   = pathsOf(random);
    const exports = exportsOf(random, paths);
    const model   = new ProjectModel(paths, exports);
    let   count   = 0;

    // What each file which the program can reach imports, by every name.
    const routes = new Map([[PROJECT_FILE, '']]);

    for (const name of NAMES) {
      for (const source of [`project:${name}`, `module:${name}`]) {
        const module = model.resultOf(source, PROJECT_FILE);

        if (!module.startsWith('(')) {
          routes.set(module, source);
        }
      }
    }

    for (const [importer, route] of routes) {
      for (const name of NAMES.filter(() => random.chance(0.3))) {
        const scheme   = random.pick(['project', 'module', 'this']);
        const source   = `${scheme}:${name}`;
        const expected = expectedOf(model, paths, importer, route, source);

        // One which imports itself is a cycle, which the model does not have.
        if (expected !== importer) {
          const imports = new Map([[PROJECT_FILE, route], [importer, source]]);
          const result  = await resultOf(paths, exports, imports,
            (count++ % LOADING_INTERVAL) === 0);
          const about   = { paths, exports, importer, source };

          seen.add(result.replace(/^[^(].*/, 'a module').replace(/ m.*:.*/, '+'));
          expect({ ...about, result })
            .toStrictEqual({ ...about, result: expected });
        }
      }
    }
  }

  // Each of the problems, a module, and a private one with how to import it.
  expect(seen.size).toBe(new Set(PROBLEMS.map(([, name]) => name)).size + 2);
});

test('the modules which can be exported are those the model has', async () => {
  const random = new GeneratorRandom(2, 'projectModel');
  const seen   = new Set();

  for (let i = 0; i < 600; i++) {
    const paths = pathsOf(random);
    const model = new ProjectModel(paths);

    for (const name of PARTS) {
      const exporter = random.pick(paths.filter(canExport));
      const route    =
        `module:${exporter.split('/').slice(0, -1).join('.')}`;

      // The file is one which the program can import.
      if ((exporter === PROJECT_FILE)
          || (model.resultOf(route, PROJECT_FILE) === exporter)) {
        const imports = new Map(
          (exporter === PROJECT_FILE) ? [] : [[PROJECT_FILE, route]]);
        const result  =
          await resultOf(paths, new Map([[exporter, [name]]]), imports,
            name === PARTS[0]);
        const module  = model.exportOf(name, exporter);
        const about   = { paths, exporter, name };

        seen.add(module.replace(/^[^(].*/, 'a module'));
        expect({ ...about, result }).toStrictEqual(
          { ...about, result: module.startsWith('(') ? module : exporter });
      }
    }
  }

  // All but what is private, and what is below a file.
  expect(seen.size).toBe(new Set(PROBLEMS.map(([, name]) => name)).size - 1);
});
