import { FabrivalArgumentError } from '@this/fabrival';

/**
 * The `--atomic-writes` option: its parsing, and the decision it leads to given
 * whether the output is a terminal, which the CLI finds out and this class
 * judges, so that the decision is testable without a terminal.
 */
export class AtomicWrites {
  /** @type {string} The mode, one of {@link AtomicWrites.MODES}. */
  #mode;

  /**
   * Constructs an instance.
   *
   * @param {string} mode The mode, one of {@link AtomicWrites.MODES}.
   */
  constructor(mode) {
    if (!AtomicWrites.MODES.includes(mode)) {
      throw FabrivalArgumentError.mustBeOneOf('mode', AtomicWrites.MODES);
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
   * Decides whether each value's text is made whole before any of it is
   * written (atomic), or written as it is made (incremental). Mode `on` is
   * always atomic; `off` never is; `auto` is atomic exactly when the output
   * is not a terminal.
   *
   * @param {{ isTTY: boolean }} facts Whether the output (stdout, or the
   *   `--write-to` or `--append-to` file) is a terminal.
   * @returns {boolean} `true` iff each value is written atomically.
   */
  resolve(facts) {
    switch (this.#mode) {
      case AtomicWrites.ON: {
        return true;
      }

      case AtomicWrites.OFF: {
        return false;
      }

      default: {
        return !facts.isTTY;
      }
    }
  }

  //
  // Static members
  //

  /** @type {string} Mode: write each value as it is made. */
  static OFF = 'off';

  /** @type {string} Mode: make each value's text whole, then write it. */
  static ON = 'on';

  /** @type {string} Mode: `off` when the output is a terminal, else `on`. */
  static AUTO = 'auto';

  /** @type {ReadonlyArray<string>} All the modes. */
  static MODES =
    Object.freeze([AtomicWrites.OFF, AtomicWrites.ON, AtomicWrites.AUTO]);

  /** @type {AtomicWrites} The default, `auto`. */
  static DEFAULT = new AtomicWrites(AtomicWrites.AUTO);

  /**
   * Parses the value of an `--atomic-writes` option: `off`, `on`, or `auto`.
   *
   * @param {string} text The option value.
   * @returns {?AtomicWrites} The choice, or `null` if the text is not one.
   */
  static parse(text) {
    return AtomicWrites.MODES.includes(text) ? new AtomicWrites(text) : null;
  }

  static {
    Object.freeze(this);
  }
}
