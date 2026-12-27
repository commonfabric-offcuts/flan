import { TextInput } from '@this/cli-common';
import { FlanError, FlanRuntimeError } from '@this/error';
import { FlanText, IdentifierUtil, MessageText } from '@this/text-syntax';

/** @typedef {import('@this/flan-ast').ModuleForm} ModuleForm */
/** @typedef {import('@this/flan-ast').Project} Project */

/**
 * The project of a program in a file: how the names of its modules map to the
 * paths of files, per the manual's page on the `flan` command, as
 * `ProgramModules` of `@this/flan-exec` takes one. The module
 * `parser.tokenizer` is the file `<root>/parser/tokenizer<suffix>`, for one of
 * the project's suffixes, and just one of those files may be there. A path is
 * what the `root` and the program's own path as given make of it, for the host to
 * open as it is.
 *
 * The program's own name in the project is worked out from the text of the
 * paths alone, made absolute by the current directory, so that it does not
 * depend on which directory that is.
 */
export class ProjectFiles {
  /** @type {object} The I/O environment (see `FlanCmd.run()`). */
  #io;

  /** @type {string} The path of the root, as given, with a `/` after it. */
  #rootPath;

  /**
   * @type {ReadonlyMap<string, ModuleForm>} How a file of each of the project's
   * suffixes is read.
   */
  #suffixes;

  /** @type {?string} The program's name in the project, or `null` for none. */
  #name;

  /** @type {?string} Why it has none, or `null` if it has one. */
  #whyNoName;

  /**
   * Constructs an instance.
   *
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
   * @param {string} programPath The path of the program's file, as given.
   * @param {Project} project The project which the program declares, whose
   *   `root` has no problem (see {@link #rootProblemOf}).
   */
  constructor(io, programPath, project) {
    const { root, suffixes } = project;

    const directory = programPath.slice(0, programPath.lastIndexOf('/') + 1);
    const rootPath  = root.startsWith('/') ? root : `${directory}${root}`;

    this.#io       = io;
    this.#rootPath = rootPath.endsWith('/') ? rootPath : `${rootPath}/`;
    this.#suffixes = suffixes;

    const file  = this.#partsOf(programPath);
    const roots = this.#partsOf(rootPath);
    const parts = file.slice(roots.length);

    const isBelow = (parts.length !== 0)
      && roots.every((part, i) => part === file[i]);
    const { name = null, why = null } = isBelow
      ? ProjectFiles.#nameOf(parts, suffixes)
      : { why: 'its file is not below the `root`' };

    this.#name      = name;
    this.#whyNoName = why;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?string} The program's name in the project, or `null`. */
  get name() {
    return this.#name;
  }

  /** @returns {this} This, which finds the modules' texts too. */
  get texts() {
    return this;
  }

  /** @returns {?string} Why the program has no name, or `null` if it has. */
  get whyNoName() {
    return this.#whyNoName;
  }

  /**
   * Finds the file of a module, and reads its text.
   *
   * @param {string} name The module's whole name, without the scheme.
   * @param {string} source The name of its text, for the location of an error
   *   in it.
   * @returns {{ text: string, form: ModuleForm }|{ why: string }} The text, and
   *   how it is read, or why there is none, as the end of a sentence.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text is not
   *   UTF-8.
   */
  find(name, source) {
    const base  = `${this.#rootPath}${name.replaceAll('.', '/')}`;
    const files = [...this.#suffixes].map(
      ([suffix, form]) => ({ path: `${base}${suffix}`, form }));
    const paths = files.map(({ path }) => path);
    const none  =
      { why: `there is no ${ProjectFiles.#listOf(paths, 'or')}.` };
    let   path  = paths[0];

    try {
      let found = files;

      // With one suffix, opening its file is all there is to do.
      if (files.length > 1) {
        found = files.filter((file) => {
          ({ path } = file);
          return ProjectFiles.#elseNull(path, () => {
            this.#io.checkSource(path);
            return true;
          }) !== null;
        });
      }

      if (found.length === 0) {
        return none;
      } else if (found.length > 1) {
        const there = found.map((file) => file.path);

        return {
          why: 'there is more than one file for it: '
            + `${ProjectFiles.#listOf(there, 'and')}.`
        };
      }

      const [{ form }] = found;

      ({ path } = found[0]);

      const input =
        ProjectFiles.#elseNull(path, () => this.#io.openSource(path));

      return (input === null)
        ? none
        : { text: TextInput.readText(input, source), form };
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        return {
          why: `\`${MessageText.visibleOf(path)}\`: ${e.catalogMessage}`
        };
      }

      throw e;
    }
  }

  /**
   * Gets the names in a path once it is absolute, with no `.`, `..`, or empty
   * one among them.
   *
   * @param {string} path The path.
   * @returns {Array<string>} The names.
   */
  #partsOf(path) {
    const from = path.startsWith('/')
      ? ''
      : (this.#io.currentDirectory?.() ?? '');
    /** @type {Array<string>} */
    const result = [];

    for (const part of `${from}/${path}`.split('/')) {
      if (part === '..') {
        result.pop();
      } else if ((part !== '') && (part !== '.')) {
        result.push(part);
      }
    }

    return result;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<?string>} The host's error codes for a file which is
   * not there: there is none of the name, or one of the directories is a file.
   */
  static #ABSENT_CODES = Object.freeze(['ENOENT', 'ENOTDIR']);

  /**
   * @type {string} The error code for a path with an unpaired surrogate, which
   * no file has.
   */
  static #ILLEGAL_PATH_CODE = 'EILSEQ';

  /**
   * Gets the program's name in its project, from the names in the path of its
   * file, from the `root`. One of the project's suffixes is taken off the last,
   * the longest which it ends with; or nothing, if it has no `.`.
   *
   * @param {ReadonlyArray<string>} parts The names in the path, at least one.
   * @param {ReadonlyMap<string, ModuleForm>} suffixes The suffixes.
   * @returns {{ name: string }|{ why: string }} The name, or why it has none,
   *   as the end of a sentence.
   */
  static #nameOf(parts, suffixes) {
    const last   = /** @type {string} */ (parts.at(-1));
    const suffix = !last.includes('.')
      ? ''
      : [...suffixes.keys()].filter((s) => last.endsWith(s))
        .sort((a, b) => b.length - a.length)[0];

    if (suffix === undefined) {
      return {
        why: `the name of its file, \`${MessageText.visibleOf(last)}\`, ends `
          + 'with none of the project\'s suffixes'
      };
    }

    const names = [
      ...parts.slice(0, -1), last.slice(0, last.length - suffix.length)
    ];

    return names.every((n) => IdentifierUtil.isIdentifier(n))
      ? { name: names.join('.') }
      : {
        why: 'its path from the `root`, '
          + `\`${MessageText.visibleOf(parts.join('/'))}\`, is not one of `
          + 'identifiers'
      };
  }

  /**
   * Lists some paths as a sentence does, each as a message shows it.
   *
   * @param {ReadonlyArray<string>} paths The paths, at least one.
   * @param {string} last The word before the last one.
   * @returns {string} The list.
   */
  static #listOf(paths, last) {
    const shown = paths.map((path) => `\`${MessageText.visibleOf(path)}\``);

    return (shown.length <= 2)
      ? shown.join(` ${last} `)
      : `${shown.slice(0, -1).join(', ')}, ${last} ${shown.at(-1)}`;
  }

  /**
   * Does something with a file which may not be there.
   *
   * @template T
   * @param {string} path The file's path.
   * @param {() => T} act What to do, which throws what the host does.
   * @returns {?T} What it gives, or `null` if there is no such file.
   * @throws {FlanRuntimeError} Thrown for any other failure of the host, or for
   *   a path which no file can have.
   */
  static #elseNull(path, act) {
    if (!FlanText.isWellFormed(path)) {
      // As for the paths which a program opens (see `FabricFileSystem`).
      throw FlanRuntimeError.cannotOpenFile(ProjectFiles.#ILLEGAL_PATH_CODE);
    }

    try {
      return act();
    } catch (e) {
      const code = ProjectFiles.#codeOf(e);

      if (FlanRuntimeError.isEngineError(e)) {
        throw e;
      } else if (ProjectFiles.#ABSENT_CODES.includes(code)) {
        return null;
      }

      throw FlanRuntimeError.cannotOpenFile(code);
    }
  }

  /**
   * Gets what is wrong with a `root`, if anything: it must not be empty.
   *
   * @param {string} root The `root`.
   * @returns {?string} The message, or `null` if nothing is.
   */
  static rootProblemOf(root) {
    return (root === '')
      ? 'A project\'s `root` must not be empty; write `.` for the directory of '
        + 'the program\'s file.'
      : null;
  }

  /**
   * Gets the host's error code from what its opening of a file threw.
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

  static {
    Object.freeze(this);
  }
}
