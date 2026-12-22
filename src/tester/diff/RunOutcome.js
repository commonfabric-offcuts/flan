/**
 * What one run of `fvi` or `flan` produced: its exit status, and its stdout and
 * stderr as text. The text is the well-formed form of what was written (a lone
 * surrogate stands as `U+FFFD`), which is what a run as a process puts on its
 * descriptors as UTF-8, so that a run in process and a run of an executable
 * compare alike.
 */
export class RunOutcome {
  /** @type {number} The exit status. */
  #status;

  /** @type {string} What was written to stdout. */
  #stdout;

  /** @type {string} What was written to stderr. */
  #stderr;

  /**
   * Constructs an instance.
   *
   * @param {number} status The exit status.
   * @param {string} stdout What was written to stdout.
   * @param {string} stderr What was written to stderr.
   */
  constructor(status, stdout, stderr) {
    this.#status = status;
    this.#stdout = RunOutcome.#wellFormed(stdout);
    this.#stderr = RunOutcome.#wellFormed(stderr);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The exit status. */
  get status() {
    return this.#status;
  }

  /** @returns {string} What was written to stderr. */
  get stderr() {
    return this.#stderr;
  }

  /** @returns {string} What was written to stdout. */
  get stdout() {
    return this.#stdout;
  }

  /**
   * Indicates whether this instance and another have the same status, stdout,
   * and stderr.
   *
   * @param {RunOutcome} other The other.
   * @returns {boolean} `true` iff they do.
   */
  equals(other) {
    return (this.#status === other.#status)
      && (this.#stdout === other.#stdout)
      && (this.#stderr === other.#stderr);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a lone surrogate. */
  static #LONE_SURROGATE_REGEX =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

  /** @type {RunOutcome} The outcome of a run killed at its time limit. */
  static TIMED_OUT = new RunOutcome(-1, '', '(timed out)\n');

  /**
   * Gets the well-formed form of a text, each lone surrogate replaced by
   * `U+FFFD`, as encoding it as UTF-8 does.
   *
   * @param {string} text The text.
   * @returns {string} The well-formed text.
   */
  static #wellFormed(text) {
    return text.replace(RunOutcome.#LONE_SURROGATE_REGEX, '\uFFFD');
  }

  static {
    Object.freeze(this);
  }
}
