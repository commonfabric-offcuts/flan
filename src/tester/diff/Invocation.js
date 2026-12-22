/**
 * How a build is run once: the arguments, the bytes of stdin, and the files
 * in its working directory, by name.
 */
export class Invocation {
  /** @type {ReadonlyArray<string>} The arguments. */
  #args;

  /** @type {Uint8Array} The bytes of stdin. */
  #stdin;

  /** @type {ReadonlyMap<string, Uint8Array>} The files, by name. */
  #files;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @param {Uint8Array} [stdin] The bytes of stdin.
   * @param {ReadonlyMap<string, Uint8Array>} [files] The files, by name.
   */
  constructor(args, stdin = new Uint8Array(0), files = new Map()) {
    this.#args  = Object.freeze([...args]);
    this.#stdin = stdin;
    this.#files = files;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<string>} The arguments. */
  get args() {
    return this.#args;
  }

  /** @returns {ReadonlyMap<string, Uint8Array>} The files, by name. */
  get files() {
    return this.#files;
  }

  /** @returns {Uint8Array} The bytes of stdin. */
  get stdin() {
    return this.#stdin;
  }

  static {
    Object.freeze(this);
  }
}
