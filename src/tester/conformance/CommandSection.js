/**
 * One command section of a case file: a command line and what it must
 * produce.
 */
export class CommandSection {
  /** @type {number} The 1-based line of the `$` line. */
  #line;

  /**
   * @type {string} The command line, after `$ `, with any continuation
   * lines joined by the backslash and newline that continued them.
   */
  #text;

  /** @type {Uint8Array} The expected stdout. */
  #stdout;

  /**
   * @type {?Uint8Array} The expected stderr, or `null` if the case gives
   * none (in which case it must be empty).
   */
  #stderr;

  /** @type {number} The expected exit status. */
  #status;

  /**
   * @type {?string} The name of the case's file the expected stdout was
   * taken from (a `-- < <name>` terminator), or `null` if it was written out
   * in the case.
   */
  #stdoutReference;

  /**
   * @type {?string} The name of the case's file the expected stderr was
   * taken from, or `null` if it was written out in the case, or not given.
   */
  #stderrReference;

  /**
   * @type {{ start: number, end: number }} The expectation's place in the
   * file: the 0-based indices of its first line (the line after the `$`
   * line) and of the line after its last (the `exit` line, the last
   * terminator, or the end of the file), so that a tool can replace exactly
   * the expectation.
   */
  #span;

  /**
   * @type {ReadonlyArray<string>} What the command needs of its host, by name
   * (see `HostNeeds`), from the `requires` line before it; none if it has no
   * such line.
   */
  #needs;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line of the `$` line.
   * @param {string} text The command line.
   * @param {Uint8Array} stdout The expected stdout.
   * @param {?Uint8Array} stderr The expected stderr, or `null`.
   * @param {number} status The expected exit status.
   * @param {?string} stdoutReference The case's file the expected stdout
   *   was taken from, or `null` if it was written out.
   * @param {?string} stderrReference The case's file the expected stderr
   *   was taken from, or `null` if it was written out or not given.
   * @param {{ start: number, end: number }} span The expectation's place in
   *   the file, as 0-based line indices, end exclusive.
   * @param {ReadonlyArray<string>} [needs] What it needs of its host, if it has
   *   a `requires` line.
   */
  constructor(line, text, stdout, stderr, status,
      stdoutReference, stderrReference, span, needs = []) {
    this.#line            = line;
    this.#text            = text;
    this.#stdout          = stdout;
    this.#stderr          = stderr;
    this.#status          = status;
    this.#stdoutReference = stdoutReference;
    this.#stderrReference = stderrReference;
    this.#span            = Object.freeze({ ...span });
    this.#needs           = Object.freeze([...needs]);
    Object.freeze(this);
  }

  /** @returns {number} The line of the `$` line. */
  get line() {
    return this.#line;
  }

  /**
   * @returns {ReadonlyArray<string>} What the command needs of its host, by
   * name (see `HostNeeds`).
   */
  get needs() {
    return this.#needs;
  }

  /**
   * @returns {{ start: number, end: number }} The expectation's place in the
   * file, as 0-based line indices, end exclusive; see the constructor.
   */
  get span() {
    return this.#span;
  }

  /** @returns {number} The expected exit status. */
  get status() {
    return this.#status;
  }

  /**
   * @returns {Uint8Array} The expected stderr: what the case states, or
   * nothing when it states nothing.
   */
  get stderr() {
    return this.#stderr ?? new Uint8Array(0);
  }

  /**
   * @returns {?string} The name of the case's file the expected stderr was
   * taken from, or `null` if it was written out in the case, or not given.
   */
  get stderrReference() {
    return this.#stderrReference;
  }

  /** @returns {Uint8Array} The expected stdout. */
  get stdout() {
    return this.#stdout;
  }

  /**
   * @returns {boolean} Whether the expected stdout was written out in the
   * case, as opposed to taken from a file. A `| quote` command's
   * written-out expectation is compared as a string value; one taken from a
   * file is compared bytewise like any other.
   */
  get stdoutIsLiteral() {
    return this.#stdoutReference === null;
  }

  /**
   * @returns {?string} The name of the case's file the expected stdout was
   * taken from, or `null` if it was written out in the case.
   */
  get stdoutReference() {
    return this.#stdoutReference;
  }

  /** @returns {string} The command line, after `$ `. */
  get text() {
    return this.#text;
  }

  static {
    Object.freeze(this);
  }
}
