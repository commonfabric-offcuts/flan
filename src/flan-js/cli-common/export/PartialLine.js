import { FlanArgError } from '@this/error';

import { TtyOptions } from '#x/TtyOptions';

/**
 * Whether what a run has written to a terminal leaves off partway through a
 * line, so that a tool's error message can start on a line of its own there,
 * as the manual's page on terminal output states ("An error message's line").
 * What is written to an output which is no terminal has no part in it, and
 * neither has anything when the `--tty` options say to treat every output as
 * not one.
 *
 * An instance is stateful, holding how to end the line of the last text
 * written to a terminal. All the terminals a run writes to are taken for one,
 * since they nearly always are.
 */
export class PartialLine {
  /** @type {TtyOptions} The `--tty` options. */
  #tty;

  /**
   * @type {?(text: string) => void} Function which writes text where the last
   * text written to a terminal went, or `null` if that text ended its line (or
   * there has been none).
   */
  #write = null;

  /**
   * Constructs an instance, with nothing yet written.
   *
   * @param {TtyOptions} tty The `--tty` options.
   */
  constructor(tty) {
    if (!(tty instanceof TtyOptions)) {
      throw FlanArgError.mustBe('tty', 'TtyOptions');
    }

    this.#tty = tty;
    Object.freeze(this);
  }

  /**
   * Ends the line which the last text written to a terminal left partway
   * through, if it did, by writing a newline where that text went.
   */
  end() {
    const write = this.#write;

    this.#write = null;

    if ((write !== null) && this.#tty.isTerminal({ isTTY: true })) {
      write('\n');
    }
  }

  /**
   * Notes text, or bytes, written to an output.
   *
   * @param {boolean} isTTY Whether the output is a terminal.
   * @param {string|Uint8Array} data What was written.
   * @param {(text: string) => void} write Function which writes text to that
   *   output.
   */
  note(isTTY, data, write) {
    if (!isTTY || (data.length === 0)) {
      return;
    }

    const ended = (typeof data === 'string')
      ? data.endsWith('\n')
      : (data[data.length - 1] === 0x0a);

    this.#write = ended ? null : write;
  }

  static {
    Object.freeze(this);
  }
}
