/**
 * The error of modules whose docs the reference cannot be made from: a list
 * of what is wrong with them, each a sentence which names the module and the
 * export it is about.
 */
export class ReferenceProblems extends Error {
  /** @type {ReadonlyArray<string>} The problems. */
  #problems;

  /**
   * Constructs an instance.
   *
   * @param {Array<string>} problems The problems, at least one.
   */
  constructor(problems) {
    super(problems.join('\n'));
    this.#problems = Object.freeze([...problems]);
  }

  /** @returns {ReadonlyArray<string>} The problems. */
  get problems() {
    return this.#problems;
  }

  static {
    Object.freeze(this);
  }
}
