import { FlanArgError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricForwarder, FabricRewindableInputStream
} from '@this/std-core';
import { StringUtil } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';
import { TextCollector } from '#p/TextCollector';

/** @typedef {import('#p/StreamProtocol').PublicMark} PublicMark */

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
    const path   = stream.sourceName;
    const max    = StringUtil.MAX_LENGTH;

    // The stream's own name is for an error of the stream itself.
    const { name } = stream;

    state.checkOpen(name);

    const first = state.peekAt(0, StreamProtocol.BLOCK_SIZE, name);

    if (first === null) {
      this.#afterCR = false;
      this.#owed    = false;

      return '';
    }

    // Single-chunk fast path (covers almost all lines with zero per-line
    // decoder/tally/array allocations).
    let start   = 0;
    let skipped = false;

    if (this.#afterCR && (first[0] === 0x0a)) {
      start   = 1;
      skipped = true;
    }

    const firstSearch = (start === 0) ? first : first.subarray(start);
    const firstBreak  = (firstSearch.length === 0)
      ? -1
      : StreamProtocol.indexOfBreak(firstSearch, this.#newline);

    if (firstBreak >= 0) {
      const at       = start + firstBreak;
      const consumed = at + 1;
      const sawCR    = this.#newline && (first[at] === 0x0d);
      const slice    = first.subarray(start, at);
      let   text     = '';

      if (slice.length !== 0) {
        try {
          text = StreamProtocol.decodeSingle(slice);
        } catch (e) {
          if (!(e instanceof FlanSyntaxError)
              && ((/** @type {*} */ (e))?.name !== 'TypeError')) {
            throw e;
          }

          this.#afterCR = false;
          throw StreamProtocol.invalidUtf8From(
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
    const origin    = state.origin;
    const collector = new TextCollector(
      { ...origin, afterCR: skipped ? false : origin.afterCR }, path);

    this.#afterCR = false;

    if (skipped) {
      collector.skipByte();
    }

    collector.append(firstSearch);
    state.consume(first.length);

    for (;;) {
      const view = state.peekAt(0, StreamProtocol.BLOCK_SIZE, name);

      if (view === null) {
        this.#owed = false;

        return collector.finish();
      }

      const at = StreamProtocol.indexOfBreak(view, this.#newline);

      if (at < 0) {
        collector.append(view);
        state.consume(view.length);
        continue;
      }

      const consumed = at + 1;
      const sawCR    = this.#newline && (view[at] === 0x0d);

      collector.append(view.subarray(0, at));

      const result = collector.finish();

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
    const stream    = this.#stream;
    const path      = stream.sourceName;
    const origin    = StreamProtocol.getLocation(stream);
    const collector = new TextCollector(origin, path);
    let   piece     = StreamProtocol.FIRST_PIECE_SIZE;
    let   first     = true;

    /** @type {?PublicMark} */
    let activeMark = null;
    let failure    = null;

    const releaseActive = () => {
      if (activeMark !== null) {
        const m = activeMark;

        activeMark = null;

        StreamProtocol.release(m, failure);
      }
    };

    try {
      for (;;) {
        activeMark = StreamProtocol.mark(stream);

        const bytes = StreamProtocol.readSome(stream, piece);

        if (bytes === null) {
          releaseActive();
          this.#afterCR = false;
          this.#owed    = false;

          return collector.finish();
        }

        piece = Math.min(piece * 2, StreamProtocol.BLOCK_SIZE);

        let start = 0;

        if (this.#afterCR) {
          this.#afterCR = false;

          if (bytes[0] === 0x0a) {
            start = 1;
            collector.skipByte();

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
              && StreamProtocol.detectAfterCR(stream, origin, bytes)) {
            collector.setAfterCR();
          }
        }

        const search = (start === 0) ? bytes : bytes.subarray(start);
        const relAt  = StreamProtocol.indexOfBreak(search, this.#newline);

        if (relAt < 0) {
          releaseActive();
          collector.append(search);
          continue;
        }

        const at       = start + relAt;
        const consumed = at + 1;
        const sawCR    = this.#newline && (bytes[at] === 0x0d);

        collector.append(bytes.subarray(start, at));

        const result = collector.finish();

        if (consumed < bytes.length) {
          activeMark.rewind();
          StreamProtocol.readBytesExact(stream, consumed);
        }

        releaseActive();
        this.#owed    = true;
        this.#afterCR = sawCR;

        return result;
      }
    } catch (e) {
      failure = e;
      throw e;
    } finally {
      releaseActive();
    }
  }

  static {
    Object.freeze(this);
  }
}
