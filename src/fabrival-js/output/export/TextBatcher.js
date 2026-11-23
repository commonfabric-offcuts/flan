import { FabrivalArgumentError } from '@this/error';
import { StringUtil } from '@this/util';

/**
 * Text passed on to a function in batches rather than piece by piece, for
 * the pass-through sinks (`TextPassSink`, and `@this/std-tty`'s
 * `AnsiPassSink`): we append each piece to the batch, and when a piece would
 * make the batch longer than the batch length, we pass the batch on and start
 * the next with that piece. A piece as long as a batch by itself is passed
 * on by itself, as it is, so that no batch is ever longer than the batch
 * length or than a piece. So the text passed on is the text written, in
 * order, and no string longer than the longer of those two is made, whatever
 * the length of the whole: a piece is at most `StringUtil.MAX_LENGTH` long,
 * as every string is. An instance is the state of one stream of text.
 */
export class TextBatcher {
  /** @type {(text: string) => void} Where each batch goes. */
  #write;

  /**
   * @type {number} The longest a batch may be: the batch length, or
   * `StringUtil.MAX_LENGTH` (as it was when this instance was made) if that
   * is less.
   */
  #room;

  /** @type {string} The batch so far. */
  #batch = '';

  /**
   * Constructs an instance, checking the arguments as a pass-through sink's
   * constructor passes them on.
   *
   * @param {(text: string) => void} write Function that takes each batch.
   * @param {object} options Options: `batchLength`, the batch length in
   *   UTF-16 code units, a positive integer; {@link #DEFAULT_LENGTH} when
   *   absent.
   */
  constructor(write, options) {
    if (typeof write !== 'function') {
      throw FabrivalArgumentError.mustBe('write', 'function');
    } else if ((options === null) || (typeof options !== 'object')) {
      throw FabrivalArgumentError.mustBe('options', 'object');
    }

    const { batchLength = TextBatcher.DEFAULT_LENGTH, ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FabrivalArgumentError.unknownOption('options', unknown[0]);
    } else if (!Number.isSafeInteger(batchLength) || (batchLength < 1)) {
      throw FabrivalArgumentError.mustBe('options.batchLength',
        'positive integer');
    }

    this.#write = write;
    this.#room  = Math.min(batchLength, StringUtil.MAX_LENGTH);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Passes on the batch so far, if it holds anything.
   */
  flush() {
    const batch = this.#batch;

    if (batch !== '') {
      this.#batch = '';
      this.#write(batch);
    }
  }

  /**
   * Appends a piece of text to the batch, passing the batch on first if the
   * piece would make it too long.
   *
   * @param {string} text The piece.
   */
  write(text) {
    if (text.length <= (this.#room - this.#batch.length)) {
      this.#batch += text;
      return;
    }

    this.flush();

    if (text.length < this.#room) {
      this.#batch = text;
    } else {
      this.#write(text);
    }
  }

  //
  // Static members
  //

  /**
   * @type {number} The batch length, in UTF-16 code units, when none is
   * given: long enough that a batch's fixed cost (a call, and a write of
   * whatever the function writes to) is small beside its text, short enough
   * that the text starts going out soon.
   */
  static DEFAULT_LENGTH = 64 * 1024;

  static {
    Object.freeze(this);
  }
}
