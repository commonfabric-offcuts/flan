import { TextInput } from '@this/cli-common';
import { FlanError, FlanRuntimeError } from '@this/error';
import { Project } from '@this/flan-ast';
import { FlanText, MessageText } from '@this/text-syntax';

import { Unusable } from '#p/Unusable';

/** @typedef {import('@this/flan-ast').ModuleForm} ModuleForm */
/** @typedef {import('@this/flan-exec').ModuleFound} ModuleFound */

/**
 * The project of a program in a file: how the names of its modules map to the
 * paths of files, per the manual's page on the `flan` command, as
 * `ProgramModules` of `@this/flan-exec` takes one. A part of a name is a file
 * or a directory in the directory which the part before it names, and the first
 * one is in the directory of the program's file. A path is what the program's
 * own path as given makes of it, for the host to open as it is.
 */
export class ProjectFiles {
  /** @type {object} The I/O environment (see `FlanCmd.run()`). */
  #io;

  /**
   * @type {string} The path of the project's directory, with a `/` after it, or
   * `''` for the current directory, if the program's path has none.
   */
  #directory;

  /**
   * @type {ReadonlyMap<string, ModuleForm>} How a file of each of the project's
   * suffixes is read.
   */
  #suffixes;

  /**
   * Constructs an instance.
   *
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
   * @param {string} programPath The path of the project file, as given.
   * @param {?Project} project The program's declaration, or `null` if it has
   *   none.
   */
  constructor(io, programPath, project) {
    this.#io        = io;
    this.#directory = programPath.slice(0, programPath.lastIndexOf('/') + 1);
    this.#suffixes  = project?.suffixes ?? Project.DEFAULT_SUFFIXES;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Finds what there is of a name: a file, a directory with a file of its own
   * name, or a directory without one.
   *
   * @param {string} name The whole name, without the scheme, whose every part
   *   but the last is a directory which this has found.
   * @returns {ModuleFound|{ why: string, isUnknown?: boolean }} What there is,
   *   or why there is nothing which can be used, as the end of a sentence, and
   *   whether that is that the host can't tell.
   */
  find(name) {
    const base = `${this.#directory}${name.replaceAll('.', '/')}`;

    try {
      const file = this.#fileAt(base);

      if (file !== null) {
        return {
          isDirectory: false, path: file.path, read: this.#readerOf(file)
        };
      } else if (this.#kindOf(base) !== 'directory') {
        const directory = `directory \`${MessageText.visibleOf(base)}/\``;

        return { why: `there is no ${this.#noneOf(base, directory)}.` };
      }

      this.#checkNoProject(base);

      const ownBase = `${base}/${name.slice(name.lastIndexOf('.') + 1)}`;
      const own     = this.#fileAt(ownBase);

      return {
        isDirectory: true,
        path:        own?.path ?? null,
        read:        (own === null)
          ? () => ({
            why: `there is no ${this.#noneOf(ownBase)}, so the directory \`${
              MessageText.visibleOf(base)}/\` is not a module.`
          })
          : this.#readerOf(own)
      };
    } catch (e) {
      if (e instanceof Unusable) {
        return (e.message === '')
          ? { why: e.why }
          : { why: e.why, isUnknown: true };
      }

      throw e;
    }
  }

  /**
   * Checks that a directory of a module's name is not another project's.
   *
   * @param {string} path The directory's path.
   * @throws {Unusable} Thrown if it is.
   */
  #checkNoProject(path) {
    const found = Project.FILE_NAMES.find(
      (name) => this.#kindOf(`${path}/${name}`) !== null);

    if (found !== undefined) {
      throw new Unusable(`\`${MessageText.visibleOf(path)}/\` is the directory `
        + `of another project, as it has a \`${found}\`.`);
    }
  }

  /**
   * Finds the one file for a name, of any of the project's suffixes. There
   * can't also be a directory beside it, which could be meant instead.
   *
   * @param {string} base The file's path, without its suffix.
   * @returns {?{ path: string, form: ModuleForm }} The file, or `null` if there
   *   is none.
   * @throws {Unusable} Thrown if there is more than one, or a directory too.
   */
  #fileAt(base) {
    const files = [...this.#suffixes]
      .map(([suffix, form]) => ({ path: `${base}${suffix}`, form }))
      .filter(({ path }) => this.#kindOf(path) !== null);

    if (files.length > 1) {
      const paths =
        files.map(({ path }) => `\`${MessageText.visibleOf(path)}\``);

      throw new Unusable('there is more than one file for one name: '
        + `${ProjectFiles.#joined(paths, 'and')}.`);
    } else if (files.length === 0) {
      return null;
    }

    const [file] = files;

    if (this.#kindOf(base) === 'directory') {
      throw new Unusable('there are both a file and a directory for one name: '
        + `\`${MessageText.visibleOf(file.path)}\` and `
        + `\`${MessageText.visibleOf(base)}/\`.`);
    }

    return file;
  }

  /**
   * Finds out what is at a path.
   *
   * @param {string} path The path.
   * @returns {?('directory'|'other')} What it is, or `null` for nothing.
   * @throws {Unusable} Thrown if the host can't tell.
   */
  #kindOf(path) {
    return ProjectFiles.#doneWith(path, () => this.#io.kindOf(path));
  }

  /**
   * Lists the files which there could be for a name, for the message that there
   * is none.
   *
   * @param {string} base The path of each, without its suffix.
   * @param {Array<string>} others What else there could be, as a message has
   *   it.
   * @returns {string} The list.
   */
  #noneOf(base, ...others) {
    const paths = [...this.#suffixes.keys()].map(
      (suffix) => `\`${MessageText.visibleOf(`${base}${suffix}`)}\``);

    return ProjectFiles.#joined([...paths, ...others], 'or');
  }

  /**
   * Makes what reads the text of a module.
   *
   * @param {{ path: string, form: ModuleForm }} file The module's file.
   * @returns {ModuleFound['read']} It.
   */
  #readerOf({ path, form }) {
    return () => {
      try {
        const input =
          ProjectFiles.#doneWith(path, () => this.#io.openSource(path));

        return { text: TextInput.readText(input, path), form };
      } catch (e) {
        if (e instanceof Unusable) {
          return { why: e.why };
        } else if (e instanceof FlanRuntimeError) {
          return { why: ProjectFiles.#failureAt(path, e) };
        }

        throw e;
      }
    };
  }

  //
  // Static members
  //

  /**
   * @type {string} The error code for a path with an unpaired surrogate, which
   * a file's path can't have.
   */
  static #ILLEGAL_PATH_CODE = 'EILSEQ';

  /**
   * Tells whether a file is that of a project, by its name.
   *
   * @param {string} path The file's path.
   * @returns {boolean} Whether it is.
   */
  static isProjectFile(path) {
    return Project.FILE_NAMES.includes(
      path.slice(path.lastIndexOf('/') + 1));
  }

  /**
   * Gets the path of the program to run for a path which `flan` is given: for a
   * directory, that of the project file in it, and otherwise the path itself.
   *
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
   * @param {string} path The path given.
   * @returns {{ path: string, why?: undefined }|{ path: string, why: string }}
   *   The path; or, if there is no program to run, the path to report, and why,
   *   as a message.
   */
  static programPathOf(io, path) {
    let at = path;

    try {
      if (io.kindOf(path) !== 'directory') {
        return { path };
      }
    } catch (e) {
      if (FlanRuntimeError.isEngineError(e)) {
        throw e;
      }

      // The opening of it reports what is wrong.
      return { path };
    }

    try {
      const start = path.endsWith('/') ? path : `${path}/`;
      const found = Project.FILE_NAMES.filter((name) => {
        at = `${start}${name}`;
        return ProjectFiles.#doneWith(at, () => io.kindOf(at)) !== null;
      });

      if (found.length === 1) {
        return { path: `${start}${found[0]}` };
      }

      const names = Project.FILE_NAMES.map((name) => `\`${name}\``);

      return {
        path,
        why: 'Cannot run a directory with '
          + `${(found.length === 0) ? 'no' : 'both'} ${
            names.join((found.length === 0) ? ' or ' : ' and ')}.`
      };
    } catch (e) {
      if (e instanceof Unusable) {
        return { path: at, why: e.message };
      }

      throw e;
    }
  }

  /**
   * Gets the host's error code from what its use of a path threw.
   *
   * @param {*} error The error.
   * @returns {?string} The code, or `null` if it has none.
   */
  static #codeOf(error) {
    const code = (error instanceof FlanError)
      ? /** @type {*} */ (error).problem?.facts.why
      : error?.code;

    return (typeof code === 'string') ? code : null;
  }

  /**
   * Does something with what is at a path.
   *
   * @template T
   * @param {string} path The path.
   * @param {() => T} act What to do, which throws what the host does.
   * @returns {T} What it gives.
   * @throws {Unusable} Thrown for any failure of the host, or for a path which
   *   a file can't have.
   */
  static #doneWith(path, act) {
    /** @type {?string} */
    let code = ProjectFiles.#ILLEGAL_PATH_CODE;

    // As for the paths which a program opens (see `FabricFileSystem`).
    if (FlanText.isWellFormed(path)) {
      try {
        return act();
      } catch (e) {
        if (FlanRuntimeError.isEngineError(e)) {
          throw e;
        }

        code = ProjectFiles.#codeOf(e);
      }
    }

    const failure = FlanRuntimeError.cannotOpenFile(code);

    throw new Unusable(ProjectFiles.#failureAt(path, failure), failure.message);
  }

  /**
   * Says what the host's failure with a file is.
   *
   * @param {string} path The file's path.
   * @param {FlanRuntimeError} error The error of the failure.
   * @returns {string} The end of a sentence.
   */
  static #failureAt(path, error) {
    return `\`${MessageText.visibleOf(path)}\`: ${error.catalogMessage}`;
  }

  /**
   * Joins some things as a sentence does.
   *
   * @param {ReadonlyArray<string>} items The things, at least one.
   * @param {string} last The word before the last one.
   * @returns {string} The list.
   */
  static #joined(items, last) {
    return (items.length <= 2)
      ? items.join(` ${last} `)
      : `${items.slice(0, -1).join(', ')}, ${last} ${items.at(-1)}`;
  }

  static {
    Object.freeze(this);
  }
}
