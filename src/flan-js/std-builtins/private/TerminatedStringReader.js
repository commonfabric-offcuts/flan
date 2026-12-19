import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FabricRewindableInputStream } from '@this/std-core';
import { StringUtil } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';
import { TextCollector } from '#p/TextCollector';

/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/** @typedef {import('#p/StreamProtocol').PublicMark} PublicMark */
/**
 * @typedef {{ mark: ?PublicMark, consumedPrior: boolean }} TerminatedPending
 * Interruption-recovery tracker for {@link TerminatedStringReader.readPublic}.
 */
/**
 * @typedef {{ aborted: boolean, abortedRev: number }} AbortFlag
 * Shared mutable abort state updated only on the multi-chunk fast path.
 */

/**
 * Terminated-string reading (`@newlineTerminated` and `@nullTerminated`) over
 * `RewindableInputStream` and `Forwarder` streams. Each string includes its
 * terminator (or is the remaining text before EOF), and EOF yields `null`.
 */
export class TerminatedStringReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Reads the next terminated string from a rewindable stream or forwarder.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines (`\n`, `\r`, `\r\n`)
   *   rather than null (`0x00`).
   * @param {?AbortFlag} [abortFlag] Optional abort state updated only when a
   *   multi-chunk fast-path read consumes prefix bytes mid-line.
   * @param {?TerminatedPending} [pending] Optional interruption-recovery
   *   tracker for the public path.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static read(stream, newline, abortFlag = null, pending = null) {
    if (stream instanceof FabricRewindableInputStream) {
      return TerminatedStringReader.#readFast(stream, newline, abortFlag);
    }

    return TerminatedStringReader.readPublic(stream, newline, pending);
  }

  /**
   * Reads the next terminated string using ONLY public stream/mark methods.
   * Used for `Forwarder` streams and exposed for tests comparing the shortcut
   * against the public path.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @param {?TerminatedPending} [pending] Optional interruption-recovery
   *   tracker.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static readPublic(stream, newline, pending = null) {
    const path      = stream.name;
    const origin    = StreamProtocol.getLocation(stream);
    const collector = new TextCollector(origin, path);
    let   piece     = StreamProtocol.FIRST_PIECE_SIZE;
    let   first     = true;

    /** @type {?PublicMark} */
    let activeMark    = null;
    let failed        = false;
    let consumedPrior = false;

    const releaseActive = () => {
      if (activeMark !== null) {
        const m = activeMark;

        activeMark = null;

        if (pending !== null) {
          pending.mark = null;
        }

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
        activeMark = StreamProtocol.mark(stream);

        if (pending !== null) {
          pending.mark = activeMark;
        }

        const bytes = StreamProtocol.readSome(stream, piece);

        if (bytes === null) {
          releaseActive();

          return collector.hasContent ? collector.finish() : null;
        }

        if (first) {
          first = false;

          if (StreamProtocol.detectAfterCR(stream, origin, bytes)) {
            collector.setAfterCR();
          }
        }

        piece = Math.min(piece * 2, StreamProtocol.BLOCK_SIZE);

        const at = StreamProtocol.indexOfBreak(bytes, newline);

        if (at < 0) {
          // No break in this chunk: every byte will be consumed, so release
          // this chunk's mark immediately to keep memory O(chunk).
          consumedPrior = true;

          if (pending !== null) {
            pending.consumedPrior = true;
          }

          releaseActive();
          collector.append(bytes);
          continue;
        }

        const isCR = newline && (bytes[at] === 0x0d);

        if (isCR && ((at + 1) === bytes.length)) {
          // `\r` sits at the very last byte of the chunk: all bytes through
          // `\r` are consumed, so release this chunk's mark and peek 1 byte
          // for `\n`.
          consumedPrior = true;

          if (pending !== null) {
            pending.consumedPrior = true;
          }

          releaseActive();
          collector.append(bytes);

          activeMark = StreamProtocol.mark(stream);

          if (pending !== null) {
            pending.mark = activeMark;
          }

          const next = StreamProtocol.readSome(stream, 1);

          if ((next !== null) && (next[0] === 0x0a)) {
            releaseActive();
            collector.append(next);
          } else {
            if (next !== null) {
              activeMark.rewind();
            }

            releaseActive();
          }

          return collector.finish();
        }

        const isPair   = isCR && (bytes[at + 1] === 0x0a);
        const consumed = at + (isPair ? 2 : 1);

        collector.append(bytes.subarray(0, consumed));

        if (consumed < bytes.length) {
          activeMark.rewind();
          StreamProtocol.readBytesExact(stream, consumed);
        }

        releaseActive();

        return collector.finish();
      }
    } catch (e) {
      failed = true;

      if (!StreamProtocol.isOrdinaryError(e)
          && !consumedPrior
          && (activeMark !== null)) {
        try {
          activeMark.rewind();
        } catch {
          // Preserve the original failure.
        }
      }

      throw e;
    } finally {
      releaseActive();
    }
  }

  /**
   * Same-vat fast path over `RewindableState`'s 64 KiB blocks.
   *
   * @param {FabricRewindableInputStream} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @param {?AbortFlag} abortFlag Optional abort state for multi-chunk reads.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static #readFast(stream, newline, abortFlag) {
    const state = stream.rewindState;
    const path  = stream.name;

    state.checkOpen(path);

    const first = state.peekAt(0, StreamProtocol.BLOCK_SIZE, path);

    if (first === null) {
      return null;
    }

    // Single-chunk fast path (zero per-line decoder/tally/array allocations).
    const firstAt = StreamProtocol.indexOfBreak(first, newline);

    if (firstAt >= 0) {
      const isCR = newline && (first[firstAt] === 0x0d);

      if (!isCR || ((firstAt + 1) < first.length)) {
        const isPair   = isCR && (first[firstAt + 1] === 0x0a);
        const consumed = firstAt + (isPair ? 2 : 1);
        const slice    = first.subarray(0, consumed);
        let   text;

        try {
          text = StreamProtocol.decodeSingle(slice);
        } catch (e) {
          if (!(e instanceof FlanSyntaxError)
              && ((/** @type {*} */ (e))?.name !== 'TypeError')) {
            throw e;
          }

          throw StreamProtocol.invalidUtf8From(
            state.origin, false, slice, path);
        }

        if (text.length > StringUtil.MAX_LENGTH) {
          throw FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
        }

        state.consume(consumed);

        return text;
      }
    }

    // Multi-chunk path (long line, EOF without trailing break, or `\r` at
    // chunk end needing a 1-byte peek for `\n`).
    const collector = new TextCollector(state.origin, path);
    let   view      = first;
    let   at        = firstAt;

    try {
      for (;;) {
        if (at < 0) {
          collector.append(view);

          if (abortFlag !== null) {
            abortFlag.aborted    = true;
            abortFlag.abortedRev = state.revision;
          }

          state.consume(view.length);
        } else {
          const isCR = newline && (view[at] === 0x0d);

          if (isCR && ((at + 1) === view.length)) {
            collector.append(view);

            if (abortFlag !== null) {
              abortFlag.aborted    = true;
              abortFlag.abortedRev = state.revision;
            }

            state.consume(view.length);

            const next = state.peekAt(0, 1, path);

            if ((next !== null) && (next[0] === 0x0a)) {
              collector.append(next);
              state.consume(1);
            }

            const result = collector.finish();

            if (abortFlag !== null) {
              abortFlag.aborted = false;
            }

            return result;
          }

          const isPair   = isCR && (view[at + 1] === 0x0a);
          const consumed = at + (isPair ? 2 : 1);

          collector.append(view.subarray(0, consumed));

          const result = collector.finish();

          state.consume(consumed);

          if (abortFlag !== null) {
            abortFlag.aborted = false;
          }

          return result;
        }

        const nextView = state.peekAt(0, StreamProtocol.BLOCK_SIZE, path);

        if (nextView === null) {
          const result = collector.finish();

          if (abortFlag !== null) {
            abortFlag.aborted = false;
          }

          return result;
        }

        view = nextView;
        at   = StreamProtocol.indexOfBreak(view, newline);
      }
    } catch (e) {
      if ((abortFlag !== null) && StreamProtocol.isOrdinaryError(e)) {
        abortFlag.aborted = false;
      }

      throw e;
    }
  }

  static {
    Object.freeze(this);
  }
}
