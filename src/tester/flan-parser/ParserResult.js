/** @typedef {import('./ParserTask.js').ParserTask} ParserTask */

/**
 * What came of comparing the parser in Flan with the built-in one on one text.
 * Runtime-neutral.
 */
export class ParserResult {
  /** @type {ParserTask} The comparison. */
  #task;

  /** @type {string} The end it came to: a key of {@link ParserResult.ENDS}. */
  #end;

  /** @type {string} What there is to say of it, or the empty string. */
  #why;

  /**
   * Constructs an instance.
   *
   * @param {ParserTask} task The comparison.
   * @param {string} end The end it came to: a key of {@link ParserResult.ENDS}.
   * @param {string} [why] What there is to say of it.
   */
  constructor(task, end, why = '') {
    if (!Object.hasOwn(ParserResult.ENDS, end)) {
      throw new Error(`Not an end of a comparison: ${end}`);
    }

    this.#task = task;
    this.#end  = end;
    this.#why  = why;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The end: a key of {@link ParserResult.ENDS}. */
  get end() {
    return this.#end;
  }

  /** @returns {boolean} Whether the parsers do not agree on the text. */
  get isProblem() {
    return ParserResult.ENDS[this.#end];
  }

  /** @returns {ParserTask} The comparison. */
  get task() {
    return this.#task;
  }

  /** @returns {string} What there is to say of it, or the empty string. */
  get why() {
    return this.#why;
  }

  //
  // Static members
  //

  /** @type {string} The end of a text past a limit of the built-in parser. */
  static NOT_COMPARED = 'not compared';

  /** @type {string} The end of a text which stops the parser in Flan. */
  static STOPPED = 'stopped';

  /**
   * @type {Readonly<Record<string, boolean>>} The ends which a comparison can
   * come to, each with whether it is a problem. The first five are those which
   * the program of `src/examples/flan-parser/` writes, as its doc comment
   * describes them. The others are of a text at which the run of that program
   * ended: `not compared` if it was the built-in parser which stopped there, at
   * a text which is past a limit, and `stopped` if it was the parser in Flan.
   */
  static ENDS = Object.freeze({
    'same':                      false,
    'refused by both':           false,
    'different':                 true,
    'accepted':                  true,
    'refused otherwise':         true,
    [ParserResult.NOT_COMPARED]: false,
    [ParserResult.STOPPED]:      true
  });

  /**
   * @type {RegExp} Matcher for a line which the program writes for a text: the
   * text's name, a number and `.flan`; the end; and what there is to say.
   */
  static #LINE_REGEX = /^(\d+)\.flan: ([a-z ]+?)(?:: (.*))?$/;

  /**
   * Gets the results which a run of the program wrote. Any line of another form
   * is passed over.
   *
   * @param {string} stdout What it wrote.
   * @param {ReadonlyMap<number, ParserTask>} tasks The tasks which it was
   *   given, by the number in each one's name.
   * @returns {Map<ParserTask, ParserResult>} The results.
   */
  static resultsIn(stdout, tasks) {
    const result = new Map();

    for (const line of stdout.split('\n')) {
      const [, number, end, why] = ParserResult.#LINE_REGEX.exec(line) ?? [];
      const task                 = tasks.get(Number(number));

      if ((task !== undefined) && Object.hasOwn(ParserResult.ENDS, end)) {
        result.set(task, new ParserResult(task, end, why));
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
