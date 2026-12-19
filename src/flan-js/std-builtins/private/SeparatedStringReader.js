import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricForwarder, FabricRewindableInputStream
} from '@this/std-core';
import { LineTally, StringUtil, Utf8, Utf8Decoder } from '@this/util';

import { StreamReaders } from '#p/StreamReaders';

/**
 * Stateful reader for separated strings (`@newlineSeparated` or
 * `@nullSeparated`) over a `RewindableInputStream` or `Forwarder`.
 *
 * It remembers just two booleans for itself alone:
 *
 * * `#owed`: whether a string is still owed (starts `true`, so an empty input
 *   yields one `""`; set `true` whenever a separator is consumed; set `false`
 *   when EOF is reached, after which `.read()` returns `null` forever).
 * * `#afterCR`: whether the last separator consumed by this reader was `\r`
 *   (`0x0d`), so the next `.read()` skips a single leading `\n` (`0x0a`) if
 *   present without needing to wait for the byte after `\r` before returning
 *   the preceding string.
 *
 * It never reads past the separator, so other reads of the stream can be
 * interleaved between calls. On a same-vat `FabricRewindableInputStream`, it
 * decodes zero-copy from `RewindableState`'s blocks with identical observable
 * behavior to the public-method path (`readPublic()`).
 */
export class SeparatedStringReader {
  /** @type {FabricRewindableInputStream|FabricForwarder} The stream. */
  #stream;

  /**
   * @type {boolean} Whether separators are newlines (`\n`, `\r`, `\r\n`)
   * rather than null (`0x00`).
   */
  #newline;

  /** @type {boolean} Whether a string is still owed before returning `null`. */
  #owed = true;

  /** @type {boolean} Whether the last separator consumed was `\r` (`0x0d`). */
  #afterCR = false;

  /**
   * Constructs an instance.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} [newline] Whether breaks are newlines (`true`, default)
   *   rather than null (`false`).
   */
  constructor(stream, newline = true) {
    if (!(stream instanceof FabricRewindableInputStream)
        && !(stream instanceof FabricForwarder)) {
      throw FlanArgError.mustBe(
        'stream', 'FabricRewindableInputStream or FabricForwarder');
    } else if (typeof newline !== 'boolean') {
      throw FlanArgError.mustBe('newline', 'boolean');
    }

    this.#stream  = stream;
    this.#newline = newline;
  }

  //
  // Instance members
  //

  /**
   * Reads the next separated string, or `null` (`void`) once the final string
   * has been returned.
   *
   * @returns {?string} The string, or `null` after the end.
   */
  read() {
    if (!this.#owed) {
      return null;
    }

    try {
      return (this.#stream instanceof FabricRewindableInputStream)
        ? this.#readFast()
        : this.#readPublic();
    } catch (e) {
      throw (e instanceof FlanSyntaxError)
        ? FlanSyntaxError.withFormat(e, 'string')
        : e;
    }
  }

  /**
   * Reads the next separated string using ONLY public stream/mark methods.
   * Exposed for tests comparing the same-vat shortcut against the public path.
   *
   * @returns {?string} The string, or `null` after the end.
   */
  readPublic() {
    if (!this.#owed) {
      return null;
    }

    try {
      return this.#readPublic();
    } catch (e) {
      throw (e instanceof FlanSyntaxError)
        ? FlanSyntaxError.withFormat(e, 'string')
        : e;
    }
  }

  /**
   * Same-vat fast path over `RewindableState`'s 64 KiB blocks.
   *
   * @returns {string} The next string.
   */
  #readFast() {
    const stream = /** @type {FabricRewindableInputStream} */ (this.#stream);
    const state  = stream.rewindState;
    const path   = stream.name;
    const max    = StringUtil.MAX_LENGTH;

    state.checkOpen(path);

    const first = state.peekAt(0, StreamReaders.BLOCK_SIZE, path);

    if (first === null) {
      this.#afterCR = false;
      this.#owed    = false;

      return '';
    }

    // Single-chunk fast path (covers almost all lines with zero per-line
    // decoder/tally/array allocations).
    let start   = 0;
    let skipped = false;

    if (this.#afterCR) {
      if (first[0] === 0x0a) {
        start   = 1;
        skipped = true;
      }
    }

    const firstSearch = (start === 0) ? first : first.subarray(start);
    const firstBreak  = (firstSearch.length === 0)
      ? -1
      : StreamReaders.indexOfBreak(firstSearch, this.#newline);

    if (firstBreak >= 0) {
      const at       = start + firstBreak;
      const consumed = at + 1;
      const sawCR    = this.#newline && (first[at] === 0x0d);
      const slice    = first.subarray(start, at);
      let   text     = '';

      if (slice.length !== 0) {
        try {
          text = SeparatedStringReader.#decodeSingle(slice);
        } catch {
          this.#afterCR = false;
          throw SeparatedStringReader.#invalidUtf8From(
            state.origin, skipped, slice, path);
        }

        if (text.length > max) {
          this.#afterCR = false;
          throw FlanRuntimeError.textTooLong(max);
        }
      }

      state.consume(consumed);
      this.#owed    = true;
      this.#afterCR = sawCR;

      return text;
    }

    // Multi-chunk path (line spans multiple reads or hits EOF in first chunk).
    const origin     = state.origin;
    let   originByte = origin.byte;
    const tally      = LineTally.startingAt({
      line:    origin.line,
      column:  origin.column,
      afterCR: skipped ? false : origin.afterCR
    });
    const decoder = new Utf8Decoder(path);
    const pieces  = [];
    let   pending = StreamReaders.EMPTY_BYTES;
    let   rawAt   = 0;
    let   length  = 0;

    const appendText = (/** @type {Uint8Array} */ slice) => {
      if (slice.length === 0) {
        return;
      }

      const byteStart = decoder.byteOffset;

      rawAt += slice.length;

      const decoded = StreamReaders.decodeWithPending(
        decoder, pending, slice, byteStart, rawAt);

      pending = decoded.pending;

      if (decoded.text !== '') {
        length += decoded.text.length;

        if (length > max) {
          throw FlanRuntimeError.textTooLong(max);
        }

        tally.add(decoded.text);
        pieces.push(decoded.text);
      }

      if (decoded.problem !== null) {
        throw FlanSyntaxError.invalidUtf8(
          originByte + decoded.problem,
          { path, line: tally.line, column: tally.column });
      }
    };

    const finishText = () => {
      try {
        decoder.finish();
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          throw FlanSyntaxError.invalidUtf8(
            originByte + decoder.byteOffset,
            { path, line: tally.line, column: tally.column });
        }

        throw e;
      }

      return pieces.join('');
    };

    // Consume the first chunk (which had no break).
    this.#afterCR = false;

    if (skipped) {
      originByte++;
    }

    appendText(firstSearch);
    state.consume(first.length);

    for (;;) {
      const view = state.peekAt(0, StreamReaders.BLOCK_SIZE, path);

      if (view === null) {
        this.#owed = false;

        return finishText();
      }

      const at = StreamReaders.indexOfBreak(view, this.#newline);

      if (at < 0) {
        appendText(view);
        state.consume(view.length);
        continue;
      }

      const consumed = at + 1;
      const sawCR    = this.#newline && (view[at] === 0x0d);

      appendText(view.subarray(0, at));

      const result = finishText();

      state.consume(consumed);
      this.#owed    = true;
      this.#afterCR = sawCR;

      return result;
    }
  }

  /**
   * Public-method path using only `location`, `mark`, `readSome`, `readBytes`,
   * `rewind`, and `release`.
   *
   * @returns {string} The next string.
   */
  #readPublic() {
    const stream     = this.#stream;
    const path       = stream.name;
    const origin     = StreamReaders.getLocation(stream);
    let   originByte = origin.byte;
    const decoder    = new Utf8Decoder(path);
    let   tally      = LineTally.startingAt(origin);
    const max        = StringUtil.MAX_LENGTH;
    const pieces     = [];
    let   pending    = StreamReaders.EMPTY_BYTES;
    let   rawAt      = 0;
    let   length     = 0;
    let   piece      = StreamReaders.FIRST_PIECE_SIZE;
    let   first      = true;

    /** @type {?import('#p/StreamReaders').PublicMark} */
    let activeMark = null;
    let failed     = false;

    const releaseActive = () => {
      if (activeMark !== null) {
        const m = activeMark;

        activeMark = null;

        try {
          m.release();
        } catch (e) {
          if (!failed) {
            throw e;
          }
        }
      }
    };

    const appendText = (/** @type {Uint8Array} */ slice) => {
      if (slice.length === 0) {
        return;
      }

      const byteStart = decoder.byteOffset;

      rawAt += slice.length;

      const decoded = StreamReaders.decodeWithPending(
        decoder, pending, slice, byteStart, rawAt);

      pending = decoded.pending;

      if (decoded.text !== '') {
        length += decoded.text.length;

        if (length > max) {
          throw FlanRuntimeError.textTooLong(max);
        }

        tally.add(decoded.text);
        pieces.push(decoded.text);
      }

      if (decoded.problem !== null) {
        throw FlanSyntaxError.invalidUtf8(
          originByte + decoded.problem,
          { path, line: tally.line, column: tally.column });
      }
    };

    const finishText = () => {
      try {
        decoder.finish();
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          throw FlanSyntaxError.invalidUtf8(
            originByte + decoder.byteOffset,
            { path, line: tally.line, column: tally.column });
        }

        throw e;
      }

      return pieces.join('');
    };

    try {
      for (;;) {
        activeMark = StreamReaders.mark(stream);

        const bytes = StreamReaders.readSome(stream, piece);

        if (bytes === null) {
          releaseActive();
          this.#afterCR = false;
          this.#owed    = false;

          return finishText();
        }

        piece = Math.min(piece * 2, StreamReaders.BLOCK_SIZE);

        let start = 0;

        if (this.#afterCR) {
          this.#afterCR = false;

          if (bytes[0] === 0x0a) {
            start = 1;
            originByte++;

            if (bytes.length === 1) {
              first = false;
              releaseActive();
              continue;
            }
          }
        }

        if (first) {
          first = false;

          if ((start === 0)
              && StreamReaders.detectAfterCR(stream, origin, bytes)) {
            tally = LineTally.startingAt({ ...origin, afterCR: true });
          }
        }

        const search = (start === 0) ? bytes : bytes.subarray(start);
        const relAt  = StreamReaders.indexOfBreak(search, this.#newline);

        if (relAt < 0) {
          releaseActive();
          appendText(search);
          continue;
        }

        const at       = start + relAt;
        const consumed = at + 1;
        const sawCR    = this.#newline && (bytes[at] === 0x0d);

        appendText(bytes.subarray(start, at));

        const result = finishText();

        if (consumed < bytes.length) {
          activeMark.rewind();
          StreamReaders.readBytesExact(stream, consumed);
        }

        releaseActive();
        this.#owed    = true;
        this.#afterCR = sawCR;

        return result;
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      releaseActive();
    }
  }

  //
  // Static members
  //

  /**
   * @type {?{ decode: (bytes: Uint8Array) => string }} Stateless single-chunk
   * fatal UTF-8 decoder (preserving BOM), when the host provides
   * `TextDecoder`, else `null`.
   */
  static #SINGLE_DECODER = (typeof globalThis.TextDecoder === 'function')
    ? new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    : null;

  /**
   * Decodes a complete single-chunk UTF-8 slice without allocating a decoder.
   *
   * @param {Uint8Array} slice The bytes.
   * @returns {string} The decoded text.
   */
  static #decodeSingle(slice) {
    return (SeparatedStringReader.#SINGLE_DECODER !== null)
      ? SeparatedStringReader.#SINGLE_DECODER.decode(slice)
      : Utf8.decode(slice);
  }

  /**
   * Locates an invalid UTF-8 byte in a single-chunk slice on the cold error
   * path of `#readFast()`.
   *
   * @param {{ byte: number, line: number, column: number, afterCR: boolean }}
   *   origin Starting stream origin.
   * @param {boolean} skipped Whether a leading `\n` of `\r\n` was skipped
   *   before `slice`.
   * @param {Uint8Array} slice The invalid slice.
   * @param {?string} path Stream name, or `null`.
   * @returns {FlanSyntaxError} The located syntax error.
   */
  static #invalidUtf8From(origin, skipped, slice, path) {
    const found  = Utf8Decoder.problemOf(slice);
    const offset = found?.offset ?? slice.length;
    const tally  = LineTally.startingAt({
      line:    origin.line,
      column:  origin.column,
      afterCR: skipped ? false : origin.afterCR
    });

    if (offset > 0) {
      tally.add(SeparatedStringReader.#decodeSingle(
        slice.subarray(0, offset)));
    }

    return FlanSyntaxError.invalidUtf8(
      origin.byte + (skipped ? 1 : 0) + offset,
      { path, line: tally.line, column: tally.column });
  }

  static {
    Object.freeze(this);
  }
}
