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
   * @type {boolean} Whether a multi-chunk read was interrupted after consuming
   * prefix bytes mid-line; if left `true` by a crash or `Ctrl-C`, the next
   * `.read()` closes the stream and refuses rather than returning a partial
   * tail as a whole line.
   */
  #aborted = false;

  /**
   * @type {?{ mark: ?PublicMark, consumedPrior: boolean }} Active public-path
   * mark tracker; if `Ctrl-C` skips `finally`, the next `.read()` rewinds and
   * releases the mark (when no prior chunk was consumed) or releases it and
   * closes the stream.
   */
  #publicPending = null;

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
    if (this.#aborted || (this.#publicPending !== null)) {
      this.#recoverIfInterrupted();
    }

    if (!this.#owed) {
      return null;
    }

    try {
      return (this.#stream instanceof FabricRewindableInputStream)
        ? this.#readFast()
        : this.#readPublic();
    } catch (e) {
      if (StreamProtocol.isOrdinaryError(e)) {
        this.#aborted       = false;
        this.#publicPending = null;
      }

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
    if (this.#aborted || (this.#publicPending !== null)) {
      this.#recoverIfInterrupted();
    }

    if (!this.#owed) {
      return null;
    }

    try {
      return this.#readPublic();
    } catch (e) {
      if (StreamProtocol.isOrdinaryError(e)) {
        this.#aborted       = false;
        this.#publicPending = null;
      }

      throw (e instanceof FlanSyntaxError)
        ? FlanSyntaxError.withFormat(e, 'string')
        : e;
    }
  }

  /**
   * Handles recovery when a prior read was aborted by a stack overflow, limit
   * error, or `Ctrl-C` interrupt: either rewinds and releases a leaked
   * first-chunk mark (leaving the reader as it was before) or closes the
   * stream and throws `StreamClosed` when bytes of the item were already
   * permanently consumed.
   */
  #recoverIfInterrupted() {
    if (this.#aborted) {
      StreamProtocol.closeStream(this.#stream);
      throw FlanRuntimeError.streamClosed(this.#stream.name, true);
    }

    const pending = this.#publicPending;

    if (pending !== null) {
      this.#publicPending = null;

      if (pending.consumedPrior) {
        if (pending.mark !== null) {
          try {
            pending.mark.release();
          } catch {
            // Best-effort cleanup before closing.
          }
        }

        StreamProtocol.closeStream(this.#stream);
        throw FlanRuntimeError.streamClosed(this.#stream.name, true);
      }

      if (pending.mark !== null) {
        try {
          pending.mark.rewind();
        } finally {
          pending.mark.release();
        }
      }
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

    const first = state.peekAt(0, StreamProtocol.BLOCK_SIZE, path);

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

      if (this.#afterCR === sawCR) {
        state.consume(consumed);
      } else {
        state.advanceCursor(consumed);
        this.#afterCR = sawCR;
        state.trimIfUnmarked();
      }

      return text;
    }

    // Multi-chunk path (line spans multiple reads or hits EOF in first chunk).
    const origin    = state.origin;
    const collector = new TextCollector(
      { ...origin, afterCR: skipped ? false : origin.afterCR }, path);

    if (skipped) {
      collector.skipByte();
    }

    collector.append(firstSearch);
    this.#aborted = true;
    state.advanceCursor(first.length);
    this.#afterCR = false;
    state.trimIfUnmarked();

    for (;;) {
      const view = state.peekAt(0, StreamProtocol.BLOCK_SIZE, path);

      if (view === null) {
        const result = collector.finish();

        this.#owed    = false;
        this.#aborted = false;

        return result;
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

      state.advanceCursor(consumed);
      this.#owed    = true;
      this.#afterCR = sawCR;
      this.#aborted = false;
      state.trimIfUnmarked();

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
    const path      = stream.name;
    const origin    = StreamProtocol.getLocation(stream);
    const collector = new TextCollector(origin, path);
    let   piece     = StreamProtocol.FIRST_PIECE_SIZE;
    let   first     = true;
    let   afterCR   = this.#afterCR;

    /** @type {{ mark: ?PublicMark, consumedPrior: boolean }} */
    const pending = { mark: null, consumedPrior: false };

    this.#publicPending = pending;

    /** @type {?PublicMark} */
    let activeMark = null;
    let failed     = false;

    const releaseActive = () => {
      if (activeMark !== null) {
        const m = activeMark;

        activeMark   = null;
        pending.mark = null;

        try {
          m.release();
        } catch (e) {
          if (!failed) {
            throw e;
          }
        }
      }
    };

    try {
      for (;;) {
        activeMark   = StreamProtocol.mark(stream);
        pending.mark = activeMark;

        const bytes = StreamProtocol.readSome(stream, piece);

        if (bytes === null) {
          releaseActive();

          const result = collector.finish();

          this.#afterCR       = false;
          this.#owed          = false;
          this.#publicPending = null;

          return result;
        }

        piece = Math.min(piece * 2, StreamProtocol.BLOCK_SIZE);

        let start = 0;

        if (afterCR) {
          afterCR = false;

          if (bytes[0] === 0x0a) {
            start = 1;
            collector.skipByte();

            if (bytes.length === 1) {
              first                 = false;
              pending.consumedPrior = true;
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
          pending.consumedPrior = true;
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
        this.#owed          = true;
        this.#afterCR       = sawCR;
        this.#publicPending = null;

        return result;
      }
    } catch (e) {
      failed = true;

      if (!StreamProtocol.isOrdinaryError(e)) {
        if (!pending.consumedPrior && (activeMark !== null)) {
          try {
            activeMark.rewind();
          } catch {
            // Preserve the original failure.
          }
        } else if (pending.consumedPrior) {
          this.#aborted = true;
        }
      } else {
        this.#afterCR = afterCR;
      }

      throw e;
    } finally {
      releaseActive();
      this.#publicPending = null;
    }
  }

  static {
    Object.freeze(this);
  }
}
