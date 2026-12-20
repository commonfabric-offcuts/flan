import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { BuiltInClasses } from './BuiltInClasses.js';
import { NamespaceReader } from './NamespaceReader.js';
import { ReferenceProblems } from './ReferenceProblems.js';

/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */

/**
 * The reading of the project into the reference's model. Node-only.
 *
 * There is a namespace for each import source which a module in
 * `src/flan-system/` gives members to, `core:` and `sys:` alike, or which a
 * skeleton there declares. The modules are the ones the built JS tree,
 * `out/flan-js/`, holds, whose texts it has embedded, and its parser reads them
 * (so build first, with `scripts/dev-build --js`). No build holds the
 * skeletons, so they are read from `src/flan-system/skeletons/core/`: one for a
 * source, and one for each of its built-in classes, in a directory of the
 * source's name beside it. The built-in members of a source, which its
 * skeletons are checked against, and the names of the sources, are from the
 * library's own records. We read each source's files into a
 * `ReferenceNamespace` (see `NamespaceReader`).
 */
export class ProjectReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} The directory of the skeletons, relative to the project
   * directory.
   */
  static #SKELETON_DIR = 'src/flan-system/skeletons/core';

  /**
   * Reads the project.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<Array<ReferenceNamespace>>} The namespaces: those of
   *   `core:`, and then those of `sys:`, each in the order of their names.
   * @throws {ReferenceProblems} Thrown if a module is not documented as the
   *   reference needs, or if a skeleton does not declare just what is built
   *   in, with every such problem in the project.
   */
  static async read(projectDir) {
    const load         = async (path) => import(pathToFileURL(
      join(projectDir, 'out/flan-js/node_modules/@this', path)).href);

    const dataModel   = await load('data-model/index.js');
    const errors      = await load('error/index.js');
    const flanAst     = await load('flan-ast/index.js');
    const flanParse   = await load('flan-parse/index.js');
    const stdBuiltins = await load('std-builtins/index.js');
    const stdCore     = await load('std-core/index.js');

    // Loading this also registers the constructors of the built-in classes,
    // which `BuiltInClasses` asks about.
    const flanExec = await load('flan-exec/index.js');

    const { CORE_FLAN_SOURCES } =
      await load('flan-exec/generated/core-sources.js');
    const { SYS_FLAN_SOURCES }  =
      await load('flan-exec/generated/sys-sources.js');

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
    const classFacts = new BuiltInClasses(library,
      membersOf('base').map(([, cls]) => cls),
      [dataModel, stdBuiltins, stdCore].flatMap((m) => Object.values(m)))
      .facts();
    const builtInsOf = (name) => new Map(membersOf(name).map(
      ([key, member]) => [
        key,
        (member instanceof library.FabricClass) ? classFacts.get(key) : member
      ]));
    const modules    = new Map(Object.entries(CORE_FLAN_SOURCES));
    const skeletons  = ProjectReader.#readSkeletons(
      projectDir, ProjectReader.#SKELETON_DIR);
    const coreNames  = [...new Set([
      ...membersOf('').map(([name]) => name), ...modules.keys(),
      ...skeletons.keys(), ...ProjectReader.#readClassDirs(projectDir)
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

        classSkeletons: ProjectReader.#readSkeletons(
          projectDir, `${ProjectReader.#SKELETON_DIR}/${name}`)
      })),
      ...Object.entries(SYS_FLAN_SOURCES).map(([name, text]) => ({
        scheme:   'sys',
        name,
        module:   {
          sourcePath: `src/flan-system/${name}.flan`,
          text:       String(text)
        },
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
      throw new ReferenceProblems(problems);
    }

    return namespaces;
  }

  /**
   * Reads the project, as {@link ProjectReader.read} does, for a check of what
   * is in the docs, which has nothing to check if they cannot be read.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<?Array<ReferenceNamespace>>} The namespaces, or `null` if
   *   there are problems, which are `check-reference.js`'s to report.
   */
  static async readElseNull(projectDir) {
    try {
      return await ProjectReader.read(projectDir);
    } catch (e) {
      if (e instanceof ReferenceProblems) {
        return null;
      }

      throw e;
    }
  }

  /**
   * Finds the sources which have a directory of their classes' skeletons.
   *
   * @param {string} projectDir The project directory.
   * @returns {Array<string>} The sources' names.
   */
  static #readClassDirs(projectDir) {
    const dir = join(projectDir, ProjectReader.#SKELETON_DIR);

    return (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  }

  /**
   * Reads the skeletons of a directory.
   *
   * @param {string} projectDir The project directory.
   * @param {string} dir The directory, relative to the project's.
   * @returns {Map<string, { sourcePath: string, text: string }>} Each one's
   *   path and text, by the name of what it declares, in the order of the
   *   names.
   */
  static #readSkeletons(projectDir, dir) {
    const full = join(projectDir, dir);

    return new Map((existsSync(full) ? readdirSync(full) : [])
      .filter((file) => file.endsWith('.flan'))
      .sort()
      .map((file) => [basename(file, '.flan'), {
        sourcePath: `${dir}/${file}`,
        text:       readFileSync(join(full, file), 'utf-8')
      }]));
  }

  static {
    Object.freeze(this);
  }
}
