import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { LineTally, StringUtil, Utf8Decoder } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';

/** @typedef {import('#p/StreamProtocol').StreamOrigin} StreamOrigin */

/**
 * Incremental UTF-8 text accumulator shared by whole-stream and split-string
 * readers: decodes chunks with a {@link Utf8Decoder}, tracks lines and
 * columns via {@link LineTally} for exact UTF-8 error locations, and enforces
 * {@link StringUtil.MAX_LENGTH}.
 */
export class TextCollector {
  /** @type {?string} Stream name for errors, or `null`. */
  #path;

  /** @type {StreamOrigin} Starting stream origin. */
  #origin;

  /** @type {number} Starting byte offset (adjusted if a `\n` is skipped). */
  #originByte;

  /** @type {Utf8Decoder} Stateful UTF-8 chunk decoder. */
  #decoder;

  /** @type {LineTally} Line and column counter for UTF-8 error locations. */
  #tally;

  /** @type {Array<string>} Decoded text pieces. */
  #pieces = [];

  /** @type {number} Cumulative raw bytes appended. */
  #rawAt = 0;

  /** @type {number} Cumulative UTF-16 code units decoded. */
  #length = 0;

  /**
   * Constructs an instance.
   *
   * @param {StreamOrigin} origin Starting location and `afterCR` flag.
   * @param {?string} path Stream name for errors, or `null`.
   */
  constructor(origin, path) {
    this.#path       = path;
    this.#origin     = origin;
    this.#originByte = origin.byte;
    this.#decoder    = new Utf8Decoder();
    this.#tally      = LineTally.startingAt(origin);
  }

  /** @returns {boolean} Whether any bytes or text have been appended. */
  get hasContent() {
    return (this.#rawAt !== 0) || (this.#pieces.length !== 0);
  }

  /**
   * Appends a raw UTF-8 byte slice.
   *
   * @param {Uint8Array} slice The bytes to decode and append.
   */
  append(slice) {
    this.appendOfWhole(slice);
    this.#checkValid();
  }

  /**
   * Appends a raw UTF-8 byte slice of an input which is read to its end
   * whatever is in it: as {@link #append} does, but the error for an invalid
   * sequence waits for {@link #finish}. The bytes after one are let go.
   *
   * @param {Uint8Array} slice The bytes to decode and append.
   */
  appendOfWhole(slice) {
    if ((slice.length !== 0) && (this.#decoder.problemOffset === null)) {
      this.#rawAt += slice.length;
      this.#take(this.#decoder.decode(slice));
    }
  }

  /**
   * Finishes decoding (rejecting a truncated trailing UTF-8 sequence) and
   * returns the assembled string.
   *
   * @returns {string} The decoded text.
   */
  finish() {
    if (this.#decoder.problemOffset === null) {
      this.#take(this.#decoder.finish());
    }

    this.#checkValid();

    return this.#pieces.join('');
  }

  /**
   * Resets `#tally` with `afterCR: true` before any bytes are appended, once
   * {@link StreamProtocol.detectAfterCR} confirms the preceding byte was `\r`.
   */
  setAfterCR() {
    this.#tally = LineTally.startingAt({ ...this.#origin, afterCR: true });
  }

  /**
   * Advances `#originByte` by 1 when a leading `\n` of `\r\n` is skipped
   * before decoding begins.
   */
  skipByte() {
    this.#originByte++;
  }

  /**
   * Takes the text of a decode.
   *
   * @param {string} text The text.
   */
  #take(text) {
    if (text !== '') {
      this.#length += text.length;

      if (this.#length > StringUtil.MAX_LENGTH) {
        throw FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
      }

      this.#tally.add(text);
      this.#pieces.push(text);
    }
  }

  /**
   * Throws the error for an invalid sequence, if the decoding stopped at one:
   * it is located just past the text.
   */
  #checkValid() {
    const problem = this.#decoder.problemOffset;

    if (problem !== null) {
      throw FlanSyntaxError.invalidUtf8(
        this.#originByte + problem,
        {
          path:   this.#path,
          line:   this.#tally.line,
          column: this.#tally.column
        });
    }
  }

  static {
    Object.freeze(this);
  }
}
