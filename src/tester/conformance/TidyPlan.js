import { CaseFile } from './CaseFile.js';

/**
 * What tidying one conformance case comes to: the files which move between
 * sections of its case file and files beside it, what to write and remove to
 * move them, and whether the case is then a directory or a single file; or the
 * problem which prevents it. `CaseTidier` makes these.
 *
 * Files move only while the case is a directory. So a case which is a single
 * file becomes a directory before anything else is done, and one which is to be
 * a single file becomes that after everything else has been.
 */
export class TidyPlan {
  /** @type {string} The case file's path, as it stands. */
  #path;

  /** @type {?string} The problem, or `null` if there is none. */
  #problem;

  /**
   * @type {ReadonlyArray<string>} Names of the files which move out, to be
   * beside the case file.
   */
  #movedOut;

  /**
   * @type {ReadonlyArray<string>} Names of the files which move in, to the
   * case file.
   */
  #movedIn;

  /** @type {string} The case file's text, once tidied. */
  #text;

  /**
   * @type {ReadonlyArray<{ path: string, text: string }>} The files beside the
   * case file, once tidied.
   */
  #directoryFiles;

  /**
   * Constructs an instance.
   *
   * @param {string} path The case file's path, as it stands.
   * @param {object} parts The rest; what is left out is empty, or `null` for
   *   the problem.
   * @param {?string} [parts.problem] The problem, as a whole message which
   *   names the file, or `null` if there is none.
   * @param {Array<string>} [parts.movedOut] Names of the files which move
   *   out.
   * @param {Array<string>} [parts.movedIn] Names of the files which move in.
   * @param {string} [parts.text] The case file's text, once tidied.
   * @param {Array<{ path: string, text: string }>} [parts.directoryFiles]
   *   The files beside the case file, once tidied.
   */
  constructor(path, {
    problem = null, movedOut = [], movedIn = [], text = '',
    directoryFiles = []
  }) {
    this.#path           = path;
    this.#problem        = problem;
    this.#movedOut       = Object.freeze([...movedOut]);
    this.#movedIn        = Object.freeze([...movedIn]);
    this.#text           = text;
    this.#directoryFiles = Object.freeze(
      directoryFiles.map((file) => Object.freeze({ ...file })));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether there is anything to do: a file moves, or the
   * case goes from a directory to a single file with nothing to move.
   */
  get changes() {
    return this.moves
      || ((this.#problem === null) && (this.#path !== this.tidyPath));
  }

  /**
   * @returns {ReadonlyArray<{ path: string, text: string }>} The files beside
   * the case file, once tidied.
   */
  get directoryFiles() {
    return this.#directoryFiles;
  }

  /**
   * @returns {string} The path of the case file while the case is a directory,
   * which is where it is as files move.
   */
  get directoryForm() {
    return CaseFile.directoryFormOf(this.name);
  }

  /**
   * @returns {ReadonlyArray<{ path: string, text: string }>} The files to
   * write while the case is a directory: the new ones beside the case file, and
   * then the case file. Empty if nothing moves.
   */
  get filesToWrite() {
    if (!this.moves) {
      return [];
    }

    const newPaths = this.#movedOut.map((name) => this.#pathOf(name));

    return [
      ...this.#directoryFiles.filter(({ path }) => newPaths.includes(path)),
      { path: this.directoryForm, text: this.#text }
    ];
  }

  /**
   * @returns {ReadonlyArray<string>} Names of the files which move in, to the
   * case file.
   */
  get movedIn() {
    return this.#movedIn;
  }

  /**
   * @returns {ReadonlyArray<string>} Names of the files which move out, to be
   * beside the case file.
   */
  get movedOut() {
    return this.#movedOut;
  }

  /** @returns {boolean} Whether any file moves. */
  get moves() {
    return (this.#movedOut.length + this.#movedIn.length) !== 0;
  }

  /** @returns {string} The case's name; see {@link CaseFile.nameOf}. */
  get name() {
    return CaseFile.nameOf(this.#path);
  }

  /** @returns {string} The case file's path, as it stands. */
  get path() {
    return this.#path;
  }

  /** @returns {ReadonlyArray<string>} The paths of the files to remove. */
  get pathsToRemove() {
    return this.#movedIn.map((name) => this.#pathOf(name));
  }

  /** @returns {?string} The problem, or `null` if there is none. */
  get problem() {
    return this.#problem;
  }

  /**
   * @returns {string} The path of the temporary file by way of which the case
   * file is replaced. It is not one that a file of a case may have, so one
   * which is left behind is never taken for the case's.
   */
  get temporaryPath() {
    return this.#pathOf(TidyPlan.#TEMPORARY_NAME);
  }

  /** @returns {string} The case file's text, once tidied. */
  get text() {
    return this.#text;
  }

  /**
   * @returns {string} The case file's path, once tidied: in a case directory if
   * there are files to be beside it, and otherwise that of a single file.
   */
  get tidyPath() {
    return (this.#directoryFiles.length === 0)
      ? `${this.name}${CaseFile.SUFFIX}`
      : this.directoryForm;
  }

  /**
   * Gets the path of a file beside the case file, in the case directory.
   *
   * @param {string} name The file's name.
   * @returns {string} The path.
   */
  #pathOf(name) {
    return `${this.name}/${name}`;
  }

  //
  // Static members
  //

  /** @type {string} The name of the temporary file. */
  static #TEMPORARY_NAME = `.${CaseFile.MAIN_NAME}.tidying`;

  /**
   * Indicates whether the given path is that of a temporary file; see
   * {@link TidyPlan#temporaryPath}.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it is.
   */
  static isTemporaryPath(path) {
    return path.endsWith(`/${TidyPlan.#TEMPORARY_NAME}`);
  }

  static {
    Object.freeze(this);
  }
}
