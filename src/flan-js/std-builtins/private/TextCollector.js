import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { LineTally, StringUtil, Utf8Decoder } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';

/** @typedef {import('#p/StreamProtocol').StreamOrigin} StreamOrigin */

/**
 * Incremental UTF-8 text accumulator shared by whole-stream and split-string
 * readers: decodes chunks with {@link StreamProtocol.decodeWithPending},
 * tracks lines and columns via {@link LineTally} for exact UTF-8 error
 * locations, and enforces {@link StringUtil.MAX_LENGTH}.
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

  /** @type {Uint8Array} Trailing incomplete UTF-8 bytes from prior chunk. */
  #pending = StreamProtocol.EMPTY_BYTES;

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
    this.#decoder    = new Utf8Decoder(path);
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
    if (slice.length === 0) {
      return;
    }

    const byteStart = this.#decoder.byteOffset;

    this.#rawAt += slice.length;

    const decoded = StreamProtocol.decodeWithPending(
      this.#decoder, this.#pending, slice, byteStart, this.#rawAt);

    this.#pending = decoded.pending;

    if (decoded.text !== '') {
      this.#length += decoded.text.length;

      if (this.#length > StringUtil.MAX_LENGTH) {
        throw FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
      }

      this.#tally.add(decoded.text);
      this.#pieces.push(decoded.text);
    }

    if (decoded.problem !== null) {
      throw FlanSyntaxError.invalidUtf8(
        this.#originByte + decoded.problem,
        {
          path:   this.#path,
          line:   this.#tally.line,
          column: this.#tally.column
        });
    }
  }

  /**
   * Finishes decoding (rejecting a truncated trailing UTF-8 sequence) and
   * returns the assembled string.
   *
   * @returns {string} The decoded text.
   */
  finish() {
    try {
      this.#decoder.finish();
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        throw FlanSyntaxError.invalidUtf8(
          this.#originByte + this.#decoder.byteOffset,
          {
            path:   this.#path,
            line:   this.#tally.line,
            column: this.#tally.column
          });
      }

      throw e;
    }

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

  static {
    Object.freeze(this);
  }
}
