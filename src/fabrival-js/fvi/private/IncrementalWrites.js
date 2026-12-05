import { TtyOptions } from '@this/cli-common';
import { FabrivalArgError } from '@this/fabrival';

/**
 * The `--incremental-writes` option, as parsed. The decision it leads to,
 * given the facts about the output, is the tty policy's
 * (`TtyOptions#incrementalWritesFor()`).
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
      throw FabrivalArgError.mustBeOneOf('mode', IncrementalWrites.MODES);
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
  static MODES = TtyOptions.INCREMENTAL_WRITES_MODES;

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
