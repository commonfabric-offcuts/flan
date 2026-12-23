import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FabricRewindableInputStream } from '@this/std-core';
import { StringUtil } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';
import { TextCollector } from '#p/TextCollector';

/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/** @typedef {import('#p/StreamProtocol').PublicMark} PublicMark */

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
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static read(stream, newline) {
    if (stream instanceof FabricRewindableInputStream) {
      return TerminatedStringReader.#readFast(stream, newline);
    }

    return TerminatedStringReader.readPublic(stream, newline);
  }

  /**
   * Reads the next terminated string using ONLY public stream/mark methods.
   * Used for `Forwarder` streams and exposed for tests comparing the shortcut
   * against the public path.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static readPublic(stream, newline) {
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
          releaseActive();
          collector.append(bytes);
          continue;
        }

        const isCR = newline && (bytes[at] === 0x0d);

        if (isCR && ((at + 1) === bytes.length)) {
          // `\r` sits at the very last byte of the chunk: all bytes through
          // `\r` are consumed, so release this chunk's mark and peek 1 byte
          // for `\n`.
          releaseActive();
          collector.append(bytes);

          activeMark = StreamProtocol.mark(stream);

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
      failure = e;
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
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static #readFast(stream, newline) {
    const state = stream.rewindState;
    const path  = stream.sourceName;

    // The stream's own name is for an error of the stream itself.
    const { name } = stream;

    state.checkOpen(name);

    const first = state.peekAt(0, StreamProtocol.BLOCK_SIZE, name);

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

    for (;;) {
      if (at < 0) {
        collector.append(view);
        state.consume(view.length);
      } else {
        const isCR = newline && (view[at] === 0x0d);

        if (isCR && ((at + 1) === view.length)) {
          collector.append(view);
          state.consume(view.length);

          const next = state.peekAt(0, 1, name);

          if ((next !== null) && (next[0] === 0x0a)) {
            collector.append(next);
            state.consume(1);
          }

          return collector.finish();
        }

        const isPair   = isCR && (view[at + 1] === 0x0a);
        const consumed = at + (isPair ? 2 : 1);

        collector.append(view.subarray(0, consumed));
        state.consume(consumed);

        return collector.finish();
      }

      const nextView = state.peekAt(0, StreamProtocol.BLOCK_SIZE, name);

      if (nextView === null) {
        return collector.finish();
      }

      view = nextView;
      at   = StreamProtocol.indexOfBreak(view, newline);
    }
  }

  static {
    Object.freeze(this);
  }
}
