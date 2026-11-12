import { FabrivalArgumentError, StringUtil } from '@this/fabrival';

/**
 * Output text held so that it is written in batches rather than piece by
 * piece: a run of `fvi` writes each result here, and the text goes on to its
 * destination (the sink) when it is flushed. That happens when the held text
 * reaches a limit, and whenever the owner calls {@link #flush}: `Fvi.run()`
 * does so before each read of input (so that a reader of the output sees
 * every result of the input read so far, however slowly the input arrives),
 * before anything is written to another output (so that the results before
 * an error message come before it), and at the end of the run, however it
 * ends. A text which would make the held text longer than a string can be
 * (`StringUtil.MAX_LENGTH`) first flushes what is held, so that it is never
 * joined with it; so does a text which reaches the limit by itself, so that
 * it goes to the sink as it is rather than copied into a join.
 *
 * An instance is stateful, holding the text not yet flushed.
 */
export class OutputBuffer {
  /** @type {(text: string) => void} Where flushed text goes. */
  #sink;

  /**
   * @type {number} How much text, in UTF-16 code units, may be held before
   * it is flushed.
   */
  #limit;

  /** @type {Array<string>} The held text, in order. */
  #pieces = [];

  /** @type {number} The length of the held text. */
  #length = 0;

  /**
   * @type {number} The longest the held text may be: `StringUtil.MAX_LENGTH`
   * as it was when this instance was made.
   */
  #maxLength = StringUtil.MAX_LENGTH;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} sink Where flushed text goes, as one
   *   string per flush.
   * @param {number} limit How much text, in UTF-16 code units, may be held:
   *   a write which brings the held text to this length or past it flushes
   *   it. A positive integer.
   */
  constructor(sink, limit) {
    if (typeof sink !== 'function') {
      throw FabrivalArgumentError.mustBe('sink', 'function');
    } else if (!Number.isSafeInteger(limit) || (limit < 1)) {
      throw FabrivalArgumentError.mustBe('limit', 'positive integer');
    }

    this.#sink  = sink;
    this.#limit = limit;
    Object.freeze(this);
  }

  /** @returns {number} The length of the held text, in UTF-16 code units. */
  get length() {
    return this.#length;
  }

  /**
   * Sends the held text, if there is any, to the sink. The buffer is empty
   * before the sink is called, so that a sink which throws leaves nothing
   * to be sent twice.
   */
  flush() {
    if (this.#length === 0) {
      return;
    }

    const pieces = this.#pieces;
    const text   = (pieces.length === 1) ? pieces[0] : pieces.join('');

    this.#pieces = [];
    this.#length = 0;
    this.#sink(text);
  }

  /**
   * Holds text for writing, flushing if the held text reaches the limit.
   *
   * @param {string} text The text.
   */
  write(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (text === '') {
      return;
    } else if ((text.length >= this.#limit)
        || (text.length > (this.#maxLength - this.#length))) {
      this.flush();
    }

    this.#pieces.push(text);
    this.#length += text.length;

    if (this.#length >= this.#limit) {
      this.flush();
    }
  }

  static {
    Object.freeze(this);
  }
}
