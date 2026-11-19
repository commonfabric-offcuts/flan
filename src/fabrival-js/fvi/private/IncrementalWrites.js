import { FabrivalArgumentError } from '@this/fabrival';

/**
 * The `--incremental-writes` option: its parsing, and the decision it leads
 * to given whether the output is treated as a terminal, which the CLI
 * determines (`TtyOptions#isTerminal()`) and this class judges, so that the
 * decision is testable without a terminal.
 */
export class IncrementalWrites {
  /** @type {string} The mode, one of {@link IncrementalWrites.MODES}. */
  #mode;

  /**
   * Constructs an instance.
   *
   * @param {string} mode The mode, one of {@link IncrementalWrites.MODES}.
   */
  constructor(mode) {
    if (!IncrementalWrites.MODES.includes(mode)) {
      throw FabrivalArgumentError.mustBeOneOf('mode', IncrementalWrites.MODES);
    }

    this.#mode = mode;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The mode. */
  get mode() {
    return this.#mode;
  }

  /**
   * Decides whether each result's text is written as it is made (else it is
   * made whole, and then written). Mode `on` always is; `off` never is;
   * `auto` is exactly when the output is treated as a terminal.
   *
   * @param {{ isTerminal: boolean }} facts Whether the output (stdout, or
   *   the `--write-to` or `--append-to` file) is treated as a terminal.
   * @returns {boolean} `true` iff each result is written as it is made.
   */
  resolve(facts) {
    switch (this.#mode) {
      case IncrementalWrites.ON: {
        return true;
      }

      case IncrementalWrites.OFF: {
        return false;
      }

      default: {
        return facts.isTerminal;
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} Mode: make each result's text whole, then write it. */
  static OFF = 'off';

  /** @type {string} Mode: write each result as it is made. */
  static ON = 'on';

  /**
   * @type {string} Mode: `on` when the output is treated as a terminal, else
   * `off`.
   */
  static AUTO = 'auto';

  /** @type {ReadonlyArray<string>} All the modes. */
  static MODES = Object.freeze([
    IncrementalWrites.OFF, IncrementalWrites.ON, IncrementalWrites.AUTO
  ]);

  /** @type {IncrementalWrites} The default, `auto`. */
  static DEFAULT = new IncrementalWrites(IncrementalWrites.AUTO);

  /**
   * Parses the value of an `--incremental-writes` option: `off`, `on`, or
   * `auto`.
   *
   * @param {string} text The option value.
   * @returns {?IncrementalWrites} The choice, or `null` if the text is not
   *   one.
   */
  static parse(text) {
    return IncrementalWrites.MODES.includes(text)
      ? new IncrementalWrites(text)
      : null;
  }

  static {
    Object.freeze(this);
  }
}
