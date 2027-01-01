/**
 * Whether what a run has written to a terminal leaves off partway through a
 * line, so that a tool's error message can start on a line of its own there,
 * as the manual's page on terminal output states ("An error message's line").
 * What is written to an output which is not a terminal does not count. (Where
 * the `--tty` options say to treat every output as not one, a tool does not end
 * a line at all. The tool itself checks for that.)
 *
 * An instance is stateful, holding how to end the line of the last text
 * written to a terminal. All the terminals a run writes to are taken for one,
 * since they nearly always are.
 */
export class PartialLine {
  /**
   * @type {?(text: string) => void} Function which writes text where the last
   * text written to a terminal went, or `null` if that text ended its line (or
   * there has been none).
   */
  #write = null;

  /**
   * Constructs an instance, with nothing yet written.
   */
  constructor() {
    Object.freeze(this);
  }

  /**
   * Ends the line which the last text written to a terminal left partway
   * through, if it did, by writing a newline where that text went. If that
   * fails, the line is still to be ended.
   */
  end() {
    this.#write?.('\n');
    this.#write = null;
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
