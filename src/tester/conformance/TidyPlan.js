/**
 * What tidying one conformance case comes to: the files which move between
 * its case file and its case directory, and what to write and remove to move
 * them, or the problem which prevents it. `CaseTidier` makes these.
 */
export class TidyPlan {
  /** @type {string} The case file's path. */
  #path;

  /** @type {?string} The problem, or `null` if there is none. */
  #problem;

  /**
   * @type {ReadonlyArray<string>} Names of the files which move out, to the
   * case directory.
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
   * @type {ReadonlyArray<{ path: string, text: string }>} The case
   * directory's files, once tidied.
   */
  #directoryFiles;

  /**
   * Constructs an instance.
   *
   * @param {string} path The case file's path.
   * @param {object} parts The rest; what is left out is empty, or `null` for
   *   the problem.
   * @param {?string} [parts.problem] The problem, as a whole message which
   *   names the file, or `null` if there is none.
   * @param {Array<string>} [parts.movedOut] Names of the files which move
   *   out.
   * @param {Array<string>} [parts.movedIn] Names of the files which move in.
   * @param {string} [parts.text] The case file's text, once tidied.
   * @param {Array<{ path: string, text: string }>} [parts.directoryFiles]
   *   The case directory's files, once tidied.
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
   * @returns {ReadonlyArray<{ path: string, text: string }>} The case
   * directory's files, once tidied.
   */
  get directoryFiles() {
    return this.#directoryFiles;
  }

  /**
   * @returns {ReadonlyArray<{ path: string, text: string }>} The files to
   * write: the new ones of the case directory, and then the case file. Empty
   * if nothing moves.
   */
  get filesToWrite() {
    if (!this.moves) {
      return [];
    }

    const newPaths = this.#movedOut.map((name) => this.#pathOf(name));

    return [
      ...this.#directoryFiles.filter(({ path }) => newPaths.includes(path)),
      { path: this.#path, text: this.#text }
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
   * @returns {ReadonlyArray<string>} Names of the files which move out, to
   * the case directory.
   */
  get movedOut() {
    return this.#movedOut;
  }

  /** @returns {boolean} Whether any file moves. */
  get moves() {
    return (this.#movedOut.length + this.#movedIn.length) !== 0;
  }

  /** @returns {string} The case file's path. */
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

  /** @returns {string} The case file's text, once tidied. */
  get text() {
    return this.#text;
  }

  /**
   * Gets the path of a file in the case directory.
   *
   * @param {string} name The file's name.
   * @returns {string} The path.
   */
  #pathOf(name) {
    return `${TidyPlan.directoryOf(this.#path)}/${name}`;
  }

  //
  // Static members
  //

  /**
   * Gets the path of a case file's case directory.
   *
   * @param {string} path The case file's path.
   * @returns {string} The directory's path.
   */
  static directoryOf(path) {
    return path.replace(/\.txt$/, '');
  }

  static {
    Object.freeze(this);
  }
}
