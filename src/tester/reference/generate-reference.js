/**
 * Writes, or checks, the reference, `docs/reference/`, which is generated
 * from the doc comments of the system Flan modules. Usage:
 *
 *     node generate-reference.js [--check] <project-dir>
 *
 * There is a page for each import source which a module in `src/flan-system/`
 * gives members to, `core:` and `sys:` alike, or which a skeleton there
 * declares, and an index. The modules are the ones the built JS tree,
 * `out/flan-js/`, holds, whose texts it has embedded, and its parser reads them
 * (so build first, with `scripts/dev-build --js`). No build holds the
 * skeletons, so they are read from `src/flan-system/skeletons/core/`: one for a
 * source, and one for each of its built-in classes, in a directory of the
 * source's name beside it, each of which has a page of its own. A class may
 * have no skeleton, which the pages state. The built-in members of a source,
 * which its skeletons are checked against, and the names of the sources, are
 * from the library's own records. We read each module
 * into a `ReferenceNamespace` (see `ModuleReader`), and then render them all
 * (see `ReferenceRenderer`, which has the whole layout).
 *
 * Without `--check`, we write each file which differs, and remove each file of
 * the directory which is not one of them. With `--check`, we write nothing,
 * and report each file which is out of date, missing, or left over.
 *
 * Exits 0 if all is well, 1 if `--check` finds a file which is not as it
 * should be, or if a module is not documented as the reference needs, or if a
 * skeleton does not declare just what is built in, 2 on usage problems.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { argv, exit, stderr } from 'node:process';
import { pathToFileURL } from 'node:url';

import { BuiltInClass } from './BuiltInClass.js';
import { BuiltInClasses } from './BuiltInClasses.js';
import { ModuleReader } from './ModuleReader.js';
import { ReferenceFiles } from './ReferenceFiles.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { ReferenceRenderer } from './ReferenceRenderer.js';

/** The directory of the skeletons, relative to the project directory. */
const SKELETON_DIR = 'src/flan-system/skeletons/core';

/**
 * Finds the sources which have a directory of their classes' skeletons.
 *
 * @param {string} projectDir The project directory.
 * @returns {Array<string>} The sources' names, sorted.
 */
function readClassDirs(projectDir) {
  const dir = join(projectDir, SKELETON_DIR);

  return (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Reads the texts of the skeletons of a directory.
 *
 * @param {string} projectDir The project directory.
 * @param {string} [sourceName] The name of the source whose classes' skeletons
 *   to read; by default, we read those of the sources themselves.
 * @returns {Array<[string, string]>} The name of what each one declares, and
 *   its text, in the order of the names.
 */
function readSkeletons(projectDir, sourceName = '') {
  const dir = join(projectDir, SKELETON_DIR, sourceName);

  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter((file) => file.endsWith('.flan'))
    .sort()
    .map((file) =>
      [basename(file, '.flan'), readFileSync(join(dir, file), 'utf-8')]);
}

/**
 * Runs the tool.
 *
 * @param {Array<string>} args The command-line arguments.
 * @returns {Promise<number>} The exit status.
 */
async function main(args) {
  const check = (args[0] === '--check');
  const rest  = check ? args.slice(1) : args;

  if (rest.length !== 1) {
    stderr.write(
      'Usage: node generate-reference.js [--check] <project-dir>\n');
    return 2;
  }

  const [projectDir] = rest;
  const load         = async (path) => import(pathToFileURL(
    join(projectDir, 'out/flan-js/node_modules/@this', path)).href);

  const dataModel             = await load('data-model/index.js');
  const { FlanSyntaxError }   = await load('error/index.js');
  const flanAst               = await load('flan-ast/index.js');
  const { FlanParser }        = await load('flan-parse/index.js');
  const stdBuiltins           = await load('std-builtins/index.js');
  const stdCore               = await load('std-core/index.js');
  const { CORE_FLAN_SOURCES } = await load('flan-exec/generated/core-sources.js');
  const { SYS_FLAN_SOURCES }  = await load('flan-exec/generated/sys-sources.js');

  // Loading this registers the constructors of the built-in classes, which
  // `BuiltInClasses` asks about.
  await load('flan-exec/index.js');

  const { FabricClass, FabricFunction } = dataModel;
  const { TopLevelBlocks }              = flanAst;

  const library     = { FabricFunction, FlanParser, TopLevelBlocks };
  const membersOf   = (name) => {
    const record = stdBuiltins.CoreSources.recordElseNull(
      name, stdCore.FabricIntrinsics.STANDARD);

    return (record === null)
      ? []
      : [...record.keys()].map((key) => [key, record.getElseNull(key)]);
  };
  const classFacts  = new BuiltInClasses({ ...dataModel, ...flanAst },
    membersOf('base').map(([, cls]) => cls),
    [dataModel, stdCore, stdBuiltins].flatMap((m) => Object.values(m))).facts();
  const builtInsOf  = (name) => new Map(membersOf(name).map(([key, member]) =>
    [key, (member instanceof FabricClass) ? classFacts.get(key) : member]));
  const namespaces  = [];
  const problems    = [];
  const skeletons   = readSkeletons(projectDir).filter(([name]) => {
    const isAlone = !Object.hasOwn(CORE_FLAN_SOURCES, name);

    if (!isAlone) {
      problems.push(`\`core:${name}\`: Cannot have a skeleton as well as a `
        + 'module.');
    }

    return isAlone;
  });

  for (const name of readClassDirs(projectDir)) {
    if (!skeletons.some(([key]) => key === name)) {
      problems.push(`\`core:${name}\`: Cannot have skeletons of classes `
        + `without one of the source, \`${name}.flan\`.`);
    }
  }

  const coreModules = [
    ...Object.entries(CORE_FLAN_SOURCES).map(([name, text]) => ({
      scheme:       'core',
      name,
      sourcePath:   `src/flan-system/core/${name}.flan`,
      text:         String(text),
      builtInNames: [...builtInsOf(name).keys()]
    })),
    ...skeletons.map(([name, text]) => ({
      scheme:       'core',
      name,
      sourcePath:   `${SKELETON_DIR}/${name}.flan`,
      text,
      builtInNames: [],
      skeletonOf:   builtInsOf(name),
      classTexts:   readSkeletons(projectDir, name)
    }))
  ].sort((a, b) => (a.name < b.name) ? -1 : 1);
  const modules     = [
    ...coreModules,
    ...Object.entries(SYS_FLAN_SOURCES).map(([name, text]) => ({
      scheme:       'sys',
      name,
      sourcePath:   `src/flan-system/${name}.flan`,
      text:         String(text),
      builtInNames: []
    }))
  ];

  // Runs a reading, noting its problems if it has any, and then giving `null`.
  const readElseNull = (read) => {
    try {
      return read();
    } catch (e) {
      if (e instanceof ReferenceProblems) {
        problems.push(...e.problems);
      } else if (e instanceof FlanSyntaxError) {
        problems.push(/** @type {*} */ (e).message);
      } else {
        throw e;
      }

      return null;
    }
  };

  for (const module of modules) {
    const { classTexts = [], skeletonOf = null } = /** @type {*} */ (module);
    const classes = classTexts.map(([name, text]) => {
      const builtInClass = skeletonOf.get(name);

      if (!(builtInClass instanceof BuiltInClass)) {
        problems.push(`\`core:${module.name}\`: Cannot have a skeleton of the `
          + `class \`${name}\`: it has no such class.`);
        return null;
      }

      return readElseNull(() => new ModuleReader(library, {
        scheme:       module.scheme,
        name:         module.name,
        sourcePath:   `${SKELETON_DIR}/${module.name}/${name}.flan`,
        text,
        builtInNames: [],
        builtInClass
      }).readClass());
    });
    const namespace = readElseNull(() => new ModuleReader(library, {
      ...module, classes: classes.filter((cls) => cls !== null)
    }).read());

    namespaces.push(namespace);
  }

  if (problems.length !== 0) {
    for (const problem of problems) {
      console.log(`FAIL ${problem}`);
    }

    return 1;
  }

  const sourcesWithNoPage = [...builtInsOf('').keys()]
    .filter((name) => !coreModules.some((module) => module.name === name))
    .map((name) => `core:${name}`);
  const files = new ReferenceFiles(projectDir, ReferenceRenderer.DIR,
    new ReferenceRenderer(namespaces, sourcesWithNoPage).render());

  if (!check) {
    files.write();
    return 0;
  }

  const stale = files.problems();

  for (const { path, problem } of stale) {
    console.log(`FAIL \`${path}\`: ${problem}. The reference is generated from `
      + 'the doc comments in `src/flan-system/`. Regenerate it with '
      + '`scripts/dev-lint --docs --fix` (after `scripts/dev-build --js`).');
  }

  if (stale.length === 0) {
    console.log('Reference: up to date.');
  }

  return (stale.length === 0) ? 0 : 1;
}

exit(await main(argv.slice(2)));
