import { FlanArgError } from '@this/error';
import { StringUtil, Utf8 } from '@this/util';

/**
 * Text passed on to a function in batches rather than piece by piece, for
 * the pass-through sinks (`TextPassSink`, and `@this/std-tty`'s
 * `AnsiPassSink`): we append each piece to the batch, and when there is enough
 * text for a whole batch, we pass that on. A batch is as many characters as fit
 * in the batch length, which is in bytes of UTF-8, and only the last may have
 * fewer. So where one batch ends and the next begins depends only on the whole
 * text, and not on the pieces it came in, which are an implementation's own.
 * That matters since a program can find out which of its writes failed, which
 * should be the same in every implementation. An instance is the state of one
 * stream of text.
 */
export class TextBatcher {
  /** @type {(text: string) => void} Where each batch goes. */
  #write;

  /**
   * @type {number} The longest a batch may be, in bytes of UTF-8: the batch
   * length, or `StringUtil.MAX_LENGTH` (as it was when this instance was made)
   * if that is less.
   */
  #size;

  /**
   * @type {string} The text not yet passed on. Between calls, it has fewer code
   * units than {@link #size}, though it may have more bytes.
   */
  #batch = '';

  /**
   * Constructs an instance, checking the arguments as a pass-through sink's
   * constructor passes them on.
   *
   * @param {(text: string) => void} write Function that takes each batch.
   * @param {object} options Options: `batchLength`, the batch length in
   *   bytes of UTF-8, an integer of at least 4, so that any character fits;
   *   {@link #DEFAULT_LENGTH} when absent.
   */
  constructor(write, options) {
    if (typeof write !== 'function') {
      throw FlanArgError.mustBe('write', 'function');
    } else if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const { batchLength = TextBatcher.DEFAULT_LENGTH, ...rest } = options;
    const unknown = Object.keys(rest);

    if (unknown.length !== 0) {
      throw FlanArgError.unknownOption('options', unknown);
    } else if (!Number.isSafeInteger(batchLength) || (batchLength < 4)) {
      throw FlanArgError.mustBe('options.batchLength',
        'integer of at least 4');
    }

    this.#write = write;
    this.#size  = Math.min(batchLength, StringUtil.MAX_LENGTH);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Passes on whatever text is held.
   */
  flush() {
    while (this.#batch !== '') {
      this.#passOn();
    }
  }

  /**
   * Appends a piece of text, passing on each batch which that fills.
   *
   * @param {string} text The piece.
   */
  write(text) {
    // We count the bytes only once there are as many code units as a batch has
    // bytes, each of which takes at least a byte, and not for each piece.
    let rest = text;

    for (;;) {
      const room = this.#size - this.#batch.length;

      if (rest.length < room) {
        this.#batch += rest;
        return;
      }

      this.#batch += rest.slice(0, room);
      rest         = rest.slice(room);
      this.#passOn();
    }
  }

  /**
   * Passes on one batch, of the first of the text held. If the function it goes
   * to throws, the rest of the text held is dropped, so that a later
   * {@link #flush} does not write what comes after a failure.
   */
  #passOn() {
    const held   = this.#batch;
    const length = Utf8.prefixLengthOf(held, this.#size);

    this.#batch = '';
    this.#write(held.slice(0, length));
    this.#batch = held.slice(length);
  }

  //
  // Static members
  //

  /**
   * @type {number} The batch length, in bytes of UTF-8, when none is given. It
   * is the same in every implementation: long enough that a batch's fixed cost
   * (a call, and a write of whatever the function writes to) is small beside
   * its text, and short enough that the text starts going out soon.
   */
  static DEFAULT_LENGTH = 64 * 1024;

  static {
    Object.freeze(this);
  }
}
