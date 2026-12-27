/** @typedef {import('./RunOutcome.js').RunOutcome} RunOutcome */

/**
 * Base class for a build of `fvi`, or of `flan`, that the diff tool runs: a
 * built JS tree, run in process (`InProcessBuild`), or an executable, run as a
 * process (`ExecutableBuild`). A run takes the arguments, the bytes of stdin,
 * and the files in its working directory, by name, and its result is a
 * {@link RunOutcome}.
 */
export class BaseBuild {
  /** @type {string} Where the build is: a directory or an executable. */
  #path;

  /**
   * Constructs an instance.
   *
   * @param {string} path Where the build is.
   */
  constructor(path) {
    this.#path = path;
  }

  //
  // Subclass contract
  //

  /**
   * States how the build runs, for the report: `JS tree, in process`, say.
   *
   * @abstract
   * @returns {string} The description.
   */
  _impl_kind() {
    throw new Error('Abstract method.');
  }

  /**
   * Indicates whether a run costs enough that the diff tool should read many
   * corpus items in one run, as a series of `--read-from` files, where it
   * can. The default is `false`.
   *
   * @returns {boolean} `true` iff it does.
   */
  _impl_prefersSeries() {
    return false;
  }

  /**
   * Runs the tool once.
   *
   * @abstract
   * @param {ReadonlyArray<string>} args_unused The arguments.
   * @param {Uint8Array} stdin_unused The bytes of stdin.
   * @param {ReadonlyMap<string, Uint8Array>} files_unused The files
   *   in its working directory, by name.
   * @returns {Promise<RunOutcome>} The outcome.
   */
  _impl_run(args_unused, stdin_unused, files_unused) {
    throw new Error('Abstract method.');
  }

  //
  // Instance members
  //

  /** @returns {string} Where the build is, and how it runs. */
  get description() {
    return `${this.#path} (${this._impl_kind()})`;
  }

  /** @returns {string} Where the build is. */
  get path() {
    return this.#path;
  }

  /**
   * @returns {boolean} Whether a run costs enough that many corpus items
   * should be read in one run where they can be.
   */
  get prefersSeries() {
    return this._impl_prefersSeries();
  }

  /**
   * Runs the tool once.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @param {Uint8Array} stdin The bytes of stdin.
   * @param {ReadonlyMap<string, Uint8Array>} [files] The files in its
   *   working directory, by name.
   * @returns {Promise<RunOutcome>} The outcome.
   */
  run(args, stdin, files = new Map()) {
    return this._impl_run(args, stdin, files);
  }

  //
  // Static members
  //

  /**
   * @type {string} The name of the directory which each run is in, which a run
   * can show: a program's name in its project may have it.
   */
  static DIRECTORY_NAME = 'run';

  static {
    Object.freeze(this);
  }
}
