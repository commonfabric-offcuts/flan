import { TextInput } from '@this/cli-common';
import { FlanError, FlanRuntimeError } from '@this/error';
import { FlanText, IdentifierUtil, MessageText } from '@this/text-syntax';

/**
 * The project of a program in a file: how the names of its modules map to the
 * paths of files, per the manual's page on the `flan` command, as
 * `ProgramModules` of `@this/flan-exec` takes one. The module
 * `parser.tokenizer` is the file `<root>/parser/tokenizer.flan`, and no other
 * is looked for. A path is what the `root` and the program's own path as given
 * make of it, for the host to open as it is.
 *
 * The names in the project of the program and of its directory are worked out
 * from the text of the paths alone, made absolute by the current directory, so
 * that they do not depend on which directory that is.
 */
export class ProjectFiles {
  /** @type {object} The I/O environment (see `FlanCmd.run()`). */
  #io;

  /** @type {string} The path of the root, as given, with a `/` after it. */
  #rootPath;

  /** @type {?string} The program's name in the project, or `null` for none. */
  #name;

  /**
   * @type {?string} The name in the project of the program's directory, `''`
   * for the root, or `null` for none.
   */
  #directory;

  /** @type {?string} Why its directory has none, or `null` if it has one. */
  #whyNoDirectory;

  /**
   * Constructs an instance.
   *
   * @param {object} io The I/O environment (see `FlanCmd.run()`).
   * @param {string} programPath The path of the program's file, as given.
   * @param {string} root The `root` which the program declares, which has no
   *   problem (see {@link #rootProblemOf}).
   */
  constructor(io, programPath, root) {
    const directory = programPath.slice(0, programPath.lastIndexOf('/') + 1);
    const rootPath  = root.startsWith('/') ? root : `${directory}${root}`;

    this.#io       = io;
    this.#rootPath = rootPath.endsWith('/') ? rootPath : `${rootPath}/`;

    const file  = this.#partsOf(programPath);
    const roots = this.#partsOf(rootPath);
    const parts = file.slice(roots.length);

    const last  = parts.pop();

    this.#name           = null;
    this.#directory      = null;
    this.#whyNoDirectory = null;

    if ((last === undefined) || roots.some((part, i) => part !== file[i])) {
      this.#whyNoDirectory = 'its file is not below the `root`';
    } else if (!parts.every((n) => IdentifierUtil.isIdentifier(n))) {
      this.#whyNoDirectory = 'its path from the `root`, '
        + `\`${MessageText.visibleOf(parts.join('/'))}\`, is not one of `
        + 'identifiers';
    } else {
      const dotAt = last.lastIndexOf('.');
      const stem  = (dotAt > 0) ? last.slice(0, dotAt) : last;

      this.#directory = parts.join('.');
      this.#name      = IdentifierUtil.isIdentifier(stem)
        ? [...parts, stem].join('.')
        : null;
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?string} The name in the project of the program's directory, `''`
   * for the root, or `null` for none.
   */
  get directory() {
    return this.#directory;
  }

  /** @returns {?string} The program's name in the project, or `null`. */
  get name() {
    return this.#name;
  }

  /** @returns {this} This, which finds the modules' texts too. */
  get texts() {
    return this;
  }

  /**
   * @returns {?string} Why the program's directory has no name in the project,
   * or `null` if it has.
   */
  get whyNoDirectory() {
    return this.#whyNoDirectory;
  }

  /**
   * Gets the path of a module's file, as a message shows it.
   *
   * @param {string} name The module's whole name, without the scheme.
   * @returns {string} The path.
   */
  placeOf(name) {
    return MessageText.visibleOf(this.#pathOf(name));
  }

  /**
   * Reads the text of a module, if its file is there.
   *
   * @param {string} name The module's whole name, without the scheme.
   * @param {string} source The name of its text, for the location of an error
   *   in it.
   * @returns {?string} The text, or `null` if there is no such file.
   * @throws {FlanError} Thrown if the file cannot be read, or is not UTF-8.
   */
  textElseNull(name, source) {
    const path = this.#pathOf(name);
    let   input;

    if (!FlanText.isWellFormed(path)) {
      // As for the paths which a program opens (see `FabricFileSystem`).
      throw FlanRuntimeError.cannotOpenFile(ProjectFiles.#ILLEGAL_PATH_CODE);
    }

    try {
      input = this.#io.openSource(path);
    } catch (e) {
      const code = ProjectFiles.#codeOf(e);

      if (FlanRuntimeError.isEngineError(e)) {
        throw e;
      } else if (ProjectFiles.#ABSENT_CODES.includes(code)) {
        return null;
      }

      throw FlanRuntimeError.cannotOpenFile(code);
    }

    return TextInput.readText(input, source);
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

  /**
   * Gets the path of a module's file.
   *
   * @param {string} name The module's whole name, without the scheme.
   * @returns {string} The path.
   */
  #pathOf(name) {
    return `${this.#rootPath}${name.replaceAll('.', '/')}.flan`;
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
