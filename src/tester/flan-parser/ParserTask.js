/** @typedef {import('../diff/CorpusItem.js').CorpusItem} CorpusItem */

/**
 * One comparison to make of the parser in Flan with the built-in one: a text,
 * and the form of program to parse it as. Runtime-neutral.
 */
export class ParserTask {
  /** @type {CorpusItem} The text. */
  #item;

  /** @type {string} The form, one of {@link ParserTask.FORMS}. */
  #form;

  /**
   * Constructs an instance.
   *
   * @param {CorpusItem} item The text.
   * @param {string} form The form, one of {@link ParserTask.FORMS}.
   */
  constructor(item, form) {
    this.#item = item;
    this.#form = form;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The form, one of {@link ParserTask.FORMS}. */
  get form() {
    return this.#form;
  }

  /** @returns {CorpusItem} The text. */
  get item() {
    return this.#item;
  }

  /** @returns {number} The length of the text, in bytes. */
  get size() {
    return this.#item.bytes.length;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The forms, as `flanCode.parse()` names them.
   */
  static FORMS = Object.freeze(['program', 'topLevel', 'module', 'expression']);

  /**
   * @type {number} What a text costs besides its length, in the bytes which
   * cost as much.
   */
  static #EXTRA_COST = 1000;

  /**
   * Divides tasks into batches, each for one run of the parsers: so each is of
   * one form, and all are of about the same size.
   *
   * @param {ReadonlyArray<ParserTask>} tasks The tasks.
   * @param {number} count How many batches to make of each form, at most.
   * @returns {Array<Array<ParserTask>>} The batches, the largest first.
   */
  static batchesOf(tasks, count) {
    const result = [];

    for (const form of ParserTask.FORMS) {
      const ofForm  = tasks.filter((t) => t.form === form)
        .sort((a, b) => b.size - a.size);
      const batches = Array.from({ length: Math.min(count, ofForm.length) },
        () => ({ cost: 0, tasks: /** @type {Array<ParserTask>} */ ([]) }));

      // Each goes to the batch with the least so far.
      for (const task of ofForm) {
        const least = batches.reduce((a, b) => ((b.cost < a.cost) ? b : a));

        least.tasks.push(task);
        least.cost += task.size + ParserTask.#EXTRA_COST;
      }

      result.push(...batches);
    }

    return result.sort((a, b) => b.cost - a.cost).map((b) => b.tasks);
  }

  static {
    Object.freeze(this);
  }
}
