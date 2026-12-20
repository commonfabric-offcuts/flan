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
 * from the library's own records. We read each source's files into a
 * `ReferenceNamespace` (see `NamespaceReader`), and then render them all (see
 * `ReferenceRenderer`).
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

import { BuiltInClasses } from './BuiltInClasses.js';
import { NamespaceReader } from './NamespaceReader.js';
import { ReferenceFiles } from './ReferenceFiles.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { ReferenceRenderer } from './ReferenceRenderer.js';

/** The directory of the skeletons, relative to the project directory. */
const SKELETON_DIR = 'src/flan-system/skeletons/core';

/**
 * Finds the sources which have a directory of their classes' skeletons.
 *
 * @param {string} projectDir The project directory.
 * @returns {Array<string>} The sources' names.
 */
function readClassDirs(projectDir) {
  const dir = join(projectDir, SKELETON_DIR);

  return (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/**
 * Reads the skeletons of a directory.
 *
 * @param {string} projectDir The project directory.
 * @param {string} dir The directory, relative to the project's.
 * @returns {Map<string, { sourcePath: string, text: string }>} Each one's path
 *   and text, by the name of what it declares, in the order of the names.
 */
function readSkeletons(projectDir, dir) {
  const full = join(projectDir, dir);

  return new Map((existsSync(full) ? readdirSync(full) : [])
    .filter((file) => file.endsWith('.flan'))
    .sort()
    .map((file) => [basename(file, '.flan'), {
      sourcePath: `${dir}/${file}`,
      text:       readFileSync(join(full, file), 'utf-8')
    }]));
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

  const dataModel   = await load('data-model/index.js');
  const errors      = await load('error/index.js');
  const flanAst     = await load('flan-ast/index.js');
  const flanParse   = await load('flan-parse/index.js');
  const stdBuiltins = await load('std-builtins/index.js');
  const stdCore     = await load('std-core/index.js');

  // Loading this also registers the constructors of the built-in classes, which
  // `BuiltInClasses` asks about.
  const flanExec = await load('flan-exec/index.js');

  const { CORE_FLAN_SOURCES } = await load('flan-exec/generated/core-sources.js');
  const { SYS_FLAN_SOURCES }  = await load('flan-exec/generated/sys-sources.js');

  const library    = {
    ...dataModel, ...errors, ...flanAst, ...flanExec, ...flanParse, ...stdCore
  };
  const membersOf  = (name) => {
    const record = stdBuiltins.CoreSources.recordElseNull(
      name, stdCore.FabricIntrinsics.STANDARD);

    return (record === null)
      ? []
      : [...record.keys()].map((key) => [key, record.getElseNull(key)]);
  };
  const classes    = new BuiltInClasses(library,
    membersOf('base').map(([, cls]) => cls),
    [dataModel, stdBuiltins, stdCore].flatMap((m) => Object.values(m)));
  const classFacts = classes.facts();
  const builtInsOf = (name) => new Map(membersOf(name).map(([key, member]) => {
    const isClass = (member instanceof library.FabricClass);

    return [key, isClass
      ? classFacts.get(key)
      : (classes.valueElseNull(member) ?? member)];
  }));
  const modules    = new Map(Object.entries(CORE_FLAN_SOURCES));
  const skeletons  = readSkeletons(projectDir, SKELETON_DIR);
  const coreNames  = [...new Set([
    ...modules.keys(), ...skeletons.keys(), ...readClassDirs(projectDir)
  ])];
  const sources    = [
    ...coreNames.sort().map((name) => ({
      scheme:   'core',
      name,
      module:   modules.has(name)
        ? {
          sourcePath: `src/flan-system/core/${name}.flan`,
          text:       String(modules.get(name))
        }
        : null,
      skeleton: skeletons.get(name) ?? null,
      builtIns: builtInsOf(name),

      classSkeletons: readSkeletons(projectDir, `${SKELETON_DIR}/${name}`)
    })),
    ...Object.entries(SYS_FLAN_SOURCES).map(([name, text]) => ({
      scheme:   'sys',
      name,
      module:   { sourcePath: `src/flan-system/${name}.flan`, text: String(text) },
      skeleton: null,
      builtIns: new Map()
    }))
  ];
  const namespaces = [];
  const problems   = [];

  for (const source of sources) {
    try {
      namespaces.push(new NamespaceReader(library, source).read());
    } catch (e) {
      if (e instanceof ReferenceProblems) {
        problems.push(...e.problems);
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
    .filter((name) => !coreNames.includes(name))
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
