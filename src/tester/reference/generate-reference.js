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
 * skeletons, so they are read from `src/flan-system/skeletons/core/`. The
 * built-in members of a source, which its skeleton is checked against, and the
 * names of the sources, are from the library's own records. We read each module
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

import { ModuleReader } from './ModuleReader.js';
import { ReferenceFiles } from './ReferenceFiles.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { ReferenceRenderer } from './ReferenceRenderer.js';

/** The directory of the skeletons, relative to the project directory. */
const SKELETON_DIR = 'src/flan-system/skeletons/core';

/**
 * Reads the texts of the skeletons.
 *
 * @param {string} projectDir The project directory.
 * @returns {Array<[string, string]>} The name of each one's source, and its
 *   text.
 */
function readSkeletons(projectDir) {
  const dir = join(projectDir, SKELETON_DIR);

  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter((file) => file.endsWith('.flan'))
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

  const { FabricFunction }    = await load('data-model/index.js');
  const { FlanSyntaxError }   = await load('error/index.js');
  const { TopLevelBlocks }    = await load('flan-ast/index.js');
  const { FlanParser }        = await load('flan-parse/index.js');
  const { CoreSources }       = await load('std-builtins/index.js');
  const { FabricIntrinsics }  = await load('std-core/index.js');
  const { CORE_FLAN_SOURCES } = await load('flan-exec/generated/core-sources.js');
  const { SYS_FLAN_SOURCES }  = await load('flan-exec/generated/sys-sources.js');

  const library     = { FabricFunction, FlanParser, TopLevelBlocks };
  const builtInsOf  = (name) => {
    const record =
      CoreSources.recordElseNull(name, FabricIntrinsics.STANDARD);

    return new Map((record === null)
      ? []
      : [...record.keys()].map((key) => [key, record.getElseNull(key)]));
  };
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
      skeletonOf:   builtInsOf(name)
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

  for (const module of modules) {
    try {
      namespaces.push(new ModuleReader(library, module).read());
    } catch (e) {
      if (e instanceof ReferenceProblems) {
        problems.push(...e.problems);
      } else if (e instanceof FlanSyntaxError) {
        problems.push(/** @type {*} */ (e).message);
      } else {
        throw e;
      }
    }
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
