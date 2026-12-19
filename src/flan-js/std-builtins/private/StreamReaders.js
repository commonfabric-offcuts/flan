import {
  FabricBlob, FabricInt, FabricRecord
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import {
  FabricForwarder, FabricInputStream, FabricRewindableInputStream,
  FabricStreamMark
} from '@this/std-core';
import { LineTally, StringUtil, Utf8Decoder } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */
/**
 * @typedef {{ byte: number, line: number, column: number, afterCR: boolean }}
 *   StreamOrigin
 */
/**
 * @typedef {{ text: string, charStart: number, charEnd: number,
 *   byteStart: number, byteEnd: number }} FastChunk
 */
/**
 * @typedef {{ parser: StreamParser, path: ?string, reader: *,
 *   chunks: Array<FastChunk>, chars: number, bytes: number, fed: number,
 *   at: number, rev: number, originBytes: number }} FastSeries
 */
/**
 * @typedef {{ rewind: () => void, release: () => void }} PublicMark
 */

/**
 * Format readers built over the public methods of `InputStream`,
 * `RewindableInputStream`, and `StreamMark` (`location`, `mark`, `readSome`,
 * `readBytes`, `rewind`, `release`), so they work on a `Forwarder` (or any
 * object behind a `Forwarder` implementing those methods) as well as on a
 * same-vat stream.
 *
 * For a same-vat `FabricRewindableInputStream`, an internal shortcut decodes
 * zero-copy straight from `RewindableState`'s 64 KiB blocks and caches an
 * active parser series across consecutive reads while position, revision, and
 * active mark limits remain compatible. Its observable behavior (values,
 * consumed bytes, locations, `maxBytes` enforcement, and errors) is identical
 * to the public path.
 */
export class StreamReaders {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {number} Maximum bytes pulled per read once ramped up. */
  static BLOCK_SIZE = 65536;

  /** @type {Uint8Array} Shared empty byte slice. */
  static EMPTY_BYTES = new Uint8Array(0);

  /** @type {number} Initial piece size for series/split reads. */
  static FIRST_PIECE_SIZE = 256;

  /** @type {ReadonlyMap<string, BaseFabricValue>} Empty keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Computes UTF-8 bytes through `chars` in a fast-path series.
   *
   * @param {FastSeries} series The series.
   * @param {number} chars Consumed UTF-16 code units from series start.
   * @returns {number} Consumed bytes from series start.
   */
  static bytesThroughSeries(series, chars) {
    let bytes = series.bytes;
    let from  = series.chars;

    for (const chunk of series.chunks) {
      if (chunk.charEnd <= from) {
        continue;
      } else if ((from === chunk.charStart) && (chars >= chunk.charEnd)) {
        bytes = chunk.byteEnd;
        from  = chunk.charEnd;
      } else {
        const stop = Math.min(chars, chunk.charEnd);

        bytes += ((chunk.byteEnd - chunk.byteStart) === chunk.text.length)
          ? (stop - from)
          : StreamReaders.#utf8LengthOf(
            chunk.text, from - chunk.charStart, stop - chunk.charStart);
        from = stop;
      }

      if (from === chars) {
        break;
      }
    }

    return bytes;
  }

  /**
   * Decodes `bytes` through `decoder`, tracking up to 3 trailing incomplete
   * UTF-8 bytes across chunk boundaries so invalid sequences split across
   * chunks report the exact starting byte offset.
   *
   * @param {Utf8Decoder} decoder The UTF-8 decoder.
   * @param {Uint8Array} pending Trailing incomplete bytes from prior chunk.
   * @param {Uint8Array} bytes Fresh chunk bytes.
   * @param {number} byteStart `decoder.byteOffset` before this chunk.
   * @param {number} rawEnd Cumulative raw bytes fed through this chunk.
   * @returns {{ text: string, pending: Uint8Array, problem: ?number }} Result.
   */
  static decodeWithPending(decoder, pending, bytes, byteStart, rawEnd) {
    let text;
    let problem = null;

    try {
      text = decoder.decode(bytes);
    } catch (e) {
      if (!(e instanceof FlanSyntaxError)) {
        throw e;
      }

      if (pending.length === 0) {
        const found = Utf8Decoder.problemOf(bytes);
        const end   = found?.offset ?? bytes.length;

        problem = byteStart + end;
        text    = (end > 0) ? decoder.decode(bytes.subarray(0, end)) : '';
      } else {
        const combined = new Uint8Array(pending.length + bytes.length);

        combined.set(pending, 0);
        combined.set(bytes, pending.length);

        const found = Utf8Decoder.problemOf(combined);
        const off   = found?.offset ?? combined.length;

        problem = byteStart + off;
        text    = (off > pending.length)
          ? decoder.decode(bytes.subarray(0, off - pending.length))
          : '';
      }

      return { text, pending: StreamReaders.EMPTY_BYTES, problem };
    }

    const pendingCount = rawEnd - decoder.byteOffset;
    let   nextPending  = StreamReaders.EMPTY_BYTES;

    if (pendingCount > 0) {
      if (bytes.length >= pendingCount) {
        nextPending = bytes.slice(bytes.length - pendingCount);
      } else {
        nextPending = new Uint8Array(pendingCount);
        const fromOld = pendingCount - bytes.length;

        nextPending.set(pending.subarray(pending.length - fromOld), 0);
        nextPending.set(bytes, fromOld);
      }
    }

    return { text, pending: nextPending, problem };
  }

  /**
   * Determines whether the byte just before `origin` was a carriage return
   * (`\r`), using only the public `location` getter after `firstBytes` has
   * been read from `stream`. Only inspects `stream.location` when the read
   * started at column 1 past byte 0 and `firstBytes` begins with `\n`, so
   * every other read pays nothing.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {StreamOrigin} origin Location before `firstBytes` was read.
   * @param {Uint8Array} firstBytes Non-empty first piece just read.
   * @returns {boolean} Whether `firstBytes[0]` completed a `\r\n` pair.
   */
  static detectAfterCR(stream, origin, firstBytes) {
    if ((origin.byte === 0)
        || (origin.column !== 1)
        || (firstBytes.length === 0)
        || (firstBytes[0] !== 0x0a)) {
      return false;
    }

    const after = StreamReaders.getLocation(
      /** @type {FabricRewindableInputStream|FabricForwarder} */ (stream));
    let   breaks = 1;

    for (let i = 1; i < firstBytes.length; i++) {
      const b = firstBytes[i];

      if (b === 0x0d) {
        breaks++;
      } else if ((b === 0x0a) && (firstBytes[i - 1] !== 0x0d)) {
        breaks++;
      }
    }

    return after.line < (origin.line + breaks);
  }

  /**
   * Drops chunks wholly before `series.chars` from a fast-path series.
   *
   * @param {FastSeries} series The series.
   */
  static dropConsumedSeries(series) {
    const chunks = series.chunks;
    let   count  = 0;

    while ((count < chunks.length) && (chunks[count].charEnd <= series.chars)) {
      count++;
    }

    if (count !== 0) {
      chunks.splice(0, count);
    }
  }

  /**
   * Calls the public `location` getter on a rewindable stream or forwarder
   * and validates `{ byte, line, column }`.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @returns {StreamOrigin} Validated origin (`afterCR: false`).
   */
  static getLocation(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      const { byte, line, column } = stream.rewindState.location;

      return { byte, line, column, afterCR: false };
    }

    const raw = stream.forward('get location', [], StreamReaders.#NO_KEYWORDS);

    return StreamReaders.#validateLocation(raw);
  }

  /**
   * Finds the first break byte (`\n`, `\r`, or `\0`) in `bytes`, or `-1`.
   *
   * For newlines, scans in doubling windows (`64, 128, 256, ...`) so neither
   * `\n`-only nor `\r`-only input scans past the next line when the other
   * break byte is absent from a 64 KiB block.
   *
   * @param {Uint8Array} bytes The chunk.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @returns {number} Index of first break byte, or `-1`.
   */
  static indexOfBreak(bytes, newline) {
    if (!newline) {
      return bytes.indexOf(0x00);
    }

    const len = bytes.length;
    let   off = 0;
    let   win = 64;

    while (off < len) {
      const end   = Math.min(off + win, len);
      const slice = ((off === 0) && (end === len))
        ? bytes
        : bytes.subarray(off, end);
      const lf    = slice.indexOf(0x0a);
      const cr    = ((lf < 0) ? slice : slice.subarray(0, lf)).indexOf(0x0d);

      if (cr >= 0) {
        return off + cr;
      } else if (lf >= 0) {
        return off + lf;
      }

      off  = end;
      win *= 2;
    }

    return -1;
  }

  /**
   * Calls the public `mark()` method on a rewindable stream or forwarder.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @returns {PublicMark} Validated mark wrapper.
   */
  static mark(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      const state = stream.rewindState;
      const path  = stream.name;
      const m     = state.mark(Infinity, path);

      return {
        rewind:  () => state.rewind(m, path),
        release: () => state.release(m)
      };
    }

    const raw = stream.forward('mark', [], StreamReaders.#NO_KEYWORDS);

    if (raw instanceof FabricStreamMark) {
      return {
        rewind:  () => raw.rewind(),
        release: () => raw.release()
      };
    } else if (raw instanceof FabricForwarder) {
      return {
        rewind:  () => raw.forward('rewind', [], StreamReaders.#NO_KEYWORDS),
        release: () => raw.forward('release', [], StreamReaders.#NO_KEYWORDS)
      };
    }

    throw FlanRuntimeError.methodResult(
      'mark', 'a `StreamMark`', StreamReaders.#gotText(raw));
  }

  /**
   * Calls the public `readBytes(count)` method and checks it returned a `Blob`
   * of exact length `count`.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {number} count Positive exact byte count.
   */
  static readBytesExact(stream, count) {
    let raw;

    if (stream instanceof FabricRewindableInputStream) {
      raw = stream.rewindState.readBytes(count, stream.name);
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(stream.name);
      raw = stream.state.readBytes(count, stream.name);
    } else {
      raw = stream.forward(
        'readBytes', [FabricInt.from(count)], StreamReaders.#NO_KEYWORDS);
    }

    if (!(raw instanceof FabricBlob)) {
      throw FlanRuntimeError.methodResult(
        'readBytes', `a \`Blob\` of ${count} bytes`,
        StreamReaders.#gotText(raw));
    } else if (raw.value.length !== count) {
      throw FlanRuntimeError.methodResult(
        'readBytes', `a \`Blob\` of ${count} bytes`,
        `a \`Blob\` of ${raw.value.length} bytes`);
    }
  }

  /**
   * Reads the next value of a series using ONLY public stream/mark methods
   * (rolling per-chunk marks). Used for `Forwarder` streams and exposed for
   * tests comparing the shortcut against the public path.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {?BaseFabricValue} The value, or `null` (`void`) at EOF.
   */
  static readNextPublic(stream, parser) {
    const path   = stream.name;
    const origin = StreamReaders.getLocation(stream);

    /**
     * @type {Array<{ mark: PublicMark, rawStart: number, rawEnd: number,
     *   text: string, charStart: number, charEnd: number, byteStart: number,
     *   byteEnd: number }>}
     */
    const chunks = [];
    /** @type {?{ mark: PublicMark, bytes: Uint8Array }} */
    let pendingFirst = null;
    let reader       = null;
    let failed       = false;

    const releaseBeforeFloor = (/** @type {number} */ floor) => {
      let drop = 0;

      while ((drop + 1) < chunks.length) {
        const c    = chunks[drop];
        const next = chunks[drop + 1];
        // If `c` ended mid-UTF-8 codepoint (`c.byteEnd < c.rawEnd`), keep `c`'s
        // mark until at least one char of `next` is before `floor`, ensuring
        // `consumedBytes >= next.rawStart`.
        const safe = (c.byteEnd === c.rawEnd)
          ? (c.charEnd <= floor)
          : (next.charStart < floor);

        if (!safe) {
          break;
        }

        c.mark.release();
        drop++;
      }

      if (drop > 0) {
        chunks.splice(0, drop);
      }
    };

    const releaseRemaining = () => {
      if (pendingFirst !== null) {
        const firstMark = pendingFirst.mark;

        pendingFirst = null;

        try {
          firstMark.release();
        } catch (e) {
          if (!failed) {
            throw e;
          }
        }
      }

      for (const c of chunks) {
        try {
          c.mark.release();
        } catch (e) {
          if (!failed) {
            throw e;
          }
        }
      }

      chunks.length = 0;
    };

    /**
     * Yields decoded UTF-8 chunks pulled via `mark()` + `readSome()`.
     *
     * @yields {string} Non-empty decoded text chunks.
     */
    function* textChunks() {
      const decoder = new Utf8Decoder(path);
      const tally   = LineTally.startingAt(origin);
      let   pending = StreamReaders.EMPTY_BYTES;
      let   rawAt   = 0;
      let   chars   = 0;
      let   piece   = StreamReaders.FIRST_PIECE_SIZE;

      for (;;) {
        if ((reader !== null) && (chunks.length > 1)) {
          releaseBeforeFloor(reader.rewindFloor);
        }

        let mark;
        let bytes;

        if (pendingFirst !== null) {
          mark         = pendingFirst.mark;
          bytes        = pendingFirst.bytes;
          pendingFirst = null;
        } else {
          mark = StreamReaders.mark(stream);

          try {
            bytes = StreamReaders.readSome(stream, piece);
          } catch (e) {
            try {
              mark.release();
            } catch {
              // Preserve the original read error.
            }

            throw e;
          }
        }

        if (bytes === null) {
          mark.release();

          try {
            decoder.finish();
          } catch (e) {
            if (e instanceof FlanSyntaxError) {
              throw FlanSyntaxError.invalidUtf8(
                origin.byte + decoder.byteOffset,
                { path, line: tally.line, column: tally.column });
            }

            throw e;
          }

          return;
        }

        const rawStart  = rawAt;
        const rawEnd    = rawAt + bytes.length;
        const byteStart = decoder.byteOffset;

        rawAt = rawEnd;
        piece = Math.min(piece * 2, StreamReaders.BLOCK_SIZE);

        const decoded = StreamReaders.decodeWithPending(
          decoder, pending, bytes, byteStart, rawEnd);

        pending = decoded.pending;

        const entry = {
          mark,
          rawStart,
          rawEnd,
          text:      decoded.text,
          charStart: chars,
          charEnd:   chars + decoded.text.length,
          byteStart,
          byteEnd:   decoder.byteOffset
        };

        chunks.push(entry);
        chars += decoded.text.length;

        if (decoded.text !== '') {
          tally.add(decoded.text);
          yield decoded.text;
        }

        if (decoded.problem !== null) {
          throw FlanSyntaxError.invalidUtf8(
            origin.byte + decoded.problem,
            { path, line: tally.line, column: tally.column });
        }
      }
    }

    try {
      const firstMark = StreamReaders.mark(stream);
      let   firstBytes;

      try {
        firstBytes = StreamReaders.readSome(
          stream, StreamReaders.FIRST_PIECE_SIZE);
      } catch (e) {
        try {
          firstMark.release();
        } catch {
          // Preserve the original read error.
        }

        throw e;
      }

      if (firstBytes === null) {
        firstMark.release();

        return null;
      }

      pendingFirst   = { mark: firstMark, bytes: firstBytes };
      origin.afterCR = StreamReaders.detectAfterCR(stream, origin, firstBytes);
      reader         = new (/** @type {*} */ (parser))(
        textChunks(), path, { origin });

      const value = reader.parseNext();

      if (chunks.length === 0) {
        return value;
      }

      const consumedBytes = StreamReaders.#bytesThroughChunks(
        chunks, reader.consumedLength);
      const lastChunk = chunks[chunks.length - 1];

      if (consumedBytes < lastChunk.rawEnd) {
        let targetIdx = 0;

        for (let i = chunks.length - 1; i >= 0; i--) {
          if (chunks[i].rawStart <= consumedBytes) {
            targetIdx = i;
            break;
          }
        }

        const target  = chunks[targetIdx];
        const advance = consumedBytes - target.rawStart;

        target.mark.rewind();

        if (advance > 0) {
          StreamReaders.readBytesExact(stream, advance);
        }
      }

      return value;
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      releaseRemaining();
    }
  }

  /**
   * Reads the whole rest of an input stream (or forwarder) as UTF-8 text.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {string} The decoded text (possibly empty).
   */
  static readRestText(stream) {
    const path    = stream.name;
    const origin  = StreamReaders.#originForWhole(stream);
    const decoder = new Utf8Decoder(path);
    let   tally   = LineTally.startingAt(origin);
    const max     = StringUtil.MAX_LENGTH;
    const pieces  = [];
    let   pending = StreamReaders.EMPTY_BYTES;
    let   rawAt   = 0;
    let   length  = 0;

    for (;;) {
      const bytes = StreamReaders.#nextWholeBytes(stream, path);

      if (bytes === null) {
        try {
          decoder.finish();
        } catch (e) {
          if (e instanceof FlanSyntaxError) {
            throw FlanSyntaxError.invalidUtf8(
              origin.byte + decoder.byteOffset,
              { path, line: tally.line, column: tally.column });
          }

          throw e;
        }

        return pieces.join('');
      }

      if ((rawAt === 0)
          && (stream instanceof FabricForwarder)
          && StreamReaders.detectAfterCR(stream, origin, bytes)) {
        tally = LineTally.startingAt({ ...origin, afterCR: true });
      }

      const byteStart = decoder.byteOffset;

      rawAt += bytes.length;

      const decoded = StreamReaders.decodeWithPending(
        decoder, pending, bytes, byteStart, rawAt);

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
          origin.byte + decoded.problem,
          { path, line: tally.line, column: tally.column });
      }
    }
  }

  /**
   * Calls the public `readSome(maxBytes)` method and validates that it returns
   * `void` or a non-empty `Blob` of at most `maxBytes` bytes.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {number} maxBytes Positive maximum byte count.
   * @returns {?Uint8Array} Non-empty bytes, or `null` at EOF.
   */
  static readSome(stream, maxBytes) {
    let raw;

    if (stream instanceof FabricRewindableInputStream) {
      raw = stream.rewindState.readSomeBlob(maxBytes, stream.name);
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(stream.name);
      raw = stream.state.readSomeBlob(maxBytes, stream.name);
    } else {
      raw = stream.forward(
        'readSome', [FabricInt.from(maxBytes)], StreamReaders.#NO_KEYWORDS);
    }

    if (raw === null) {
      return null;
    } else if (!(raw instanceof FabricBlob)) {
      throw FlanRuntimeError.methodResult(
        'readSome', 'a `Blob` or `void`', StreamReaders.#gotText(raw));
    } else if (raw.value.length === 0) {
      throw FlanRuntimeError.methodResult(
        'readSome', 'a non-empty `Blob` or `void`', 'an empty `Blob`');
    } else if (raw.value.length > maxBytes) {
      throw FlanRuntimeError.methodResult(
        'readSome', `a \`Blob\` of at most ${maxBytes} bytes`,
        `a \`Blob\` of ${raw.value.length} bytes`);
    }

    return raw.value;
  }

  /**
   * Reads the next string of a split `string` read from a rewindable stream
   * (or forwarder).
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines (`\n`, `\r`, `\r\n`)
   *   rather than null (`0x00`).
   * @param {boolean} terminated Whether each string includes its break.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static readSplit(stream, newline, terminated) {
    if (stream instanceof FabricRewindableInputStream) {
      return StreamReaders.#readSplitFast(stream, newline, terminated);
    }

    return StreamReaders.readSplitPublic(stream, newline, terminated);
  }

  /**
   * Reads the next split string using ONLY public stream/mark methods. Used
   * for `Forwarder` streams and exposed for tests comparing the shortcut
   * against the public path.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @param {boolean} terminated Whether each string includes its break.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static readSplitPublic(stream, newline, terminated) {
    const path    = stream.name;
    const origin  = StreamReaders.getLocation(stream);
    const decoder = new Utf8Decoder(path);
    let   tally   = LineTally.startingAt(origin);
    const max     = StringUtil.MAX_LENGTH;
    const pieces  = [];
    let   pending = StreamReaders.EMPTY_BYTES;
    let   rawAt   = 0;
    let   length  = 0;
    let   piece   = StreamReaders.FIRST_PIECE_SIZE;
    let   first   = true;

    /** @type {?PublicMark} */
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
          origin.byte + decoded.problem,
          { path, line: tally.line, column: tally.column });
      }
    };

    const finishText = () => {
      try {
        decoder.finish();
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          throw FlanSyntaxError.invalidUtf8(
            origin.byte + decoder.byteOffset,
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

          if ((rawAt === 0) && (pieces.length === 0)) {
            return null;
          }

          return finishText();
        }

        if (first) {
          first = false;

          if (StreamReaders.detectAfterCR(stream, origin, bytes)) {
            tally = LineTally.startingAt({ ...origin, afterCR: true });
          }
        }

        piece = Math.min(piece * 2, StreamReaders.BLOCK_SIZE);

        const at = StreamReaders.indexOfBreak(bytes, newline);

        if (at < 0) {
          // No break in this chunk: every byte will be consumed, so release
          // this chunk's mark immediately to keep memory O(chunk).
          releaseActive();
          appendText(bytes);
          continue;
        }

        const isCR = newline && (bytes[at] === 0x0d);

        if (isCR && ((at + 1) === bytes.length)) {
          // `\r` sits at the very last byte of the chunk: all bytes through
          // `\r` are consumed, so release this chunk's mark and peek 1 byte
          // for `\n`.
          releaseActive();
          appendText(terminated ? bytes : bytes.subarray(0, at));

          activeMark = StreamReaders.mark(stream);

          const next = StreamReaders.readSome(stream, 1);

          if ((next !== null) && (next[0] === 0x0a)) {
            releaseActive();

            if (terminated) {
              appendText(next);
            }
          } else {
            if (next !== null) {
              activeMark.rewind();
            }

            releaseActive();
          }

          return finishText();
        }

        const isPair      = isCR && (bytes[at + 1] === 0x0a);
        const breakLength = isPair ? 2 : 1;
        const consumed    = at + breakLength;

        appendText(bytes.subarray(0, terminated ? consumed : at));

        if (consumed < bytes.length) {
          activeMark.rewind();
          StreamReaders.readBytesExact(stream, consumed);
        }

        releaseActive();

        return finishText();
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      releaseActive();
    }
  }

  /**
   * Reads the whole rest of an input stream (or forwarder) as exactly one
   * value in a format (for `.readToEnd()`), parsing incrementally as chunks
   * arrive.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {BaseFabricValue} The value.
   */
  static readWhole(stream, parser) {
    const path   = stream.name;
    const origin = StreamReaders.#originForWhole(stream);

    /** @type {?Uint8Array} */
    let firstBytes  = null;
    let pulledFirst = false;

    if ((stream instanceof FabricForwarder)
        && (origin.byte > 0)
        && (origin.column === 1)) {
      firstBytes  = StreamReaders.#nextWholeBytes(stream, path);
      pulledFirst = true;

      if (firstBytes !== null) {
        origin.afterCR = StreamReaders.detectAfterCR(
          stream, origin, firstBytes);
      }
    }

    /**
     * Yields decoded UTF-8 chunks until EOF.
     *
     * @yields {string} Non-empty decoded text chunks.
     */
    function* textChunks() {
      const decoder = new Utf8Decoder(path);
      const tally   = LineTally.startingAt(origin);
      let   pending = StreamReaders.EMPTY_BYTES;
      let   rawAt   = 0;

      for (;;) {
        let bytes;

        if (pulledFirst) {
          bytes       = firstBytes;
          firstBytes  = null;
          pulledFirst = false;
        } else {
          bytes = StreamReaders.#nextWholeBytes(stream, path);
        }

        if (bytes === null) {
          try {
            decoder.finish();
          } catch (e) {
            if (e instanceof FlanSyntaxError) {
              throw FlanSyntaxError.invalidUtf8(
                origin.byte + decoder.byteOffset,
                { path, line: tally.line, column: tally.column });
            }

            throw e;
          }

          return;
        }

        const byteStart = decoder.byteOffset;

        rawAt += bytes.length;

        const decoded = StreamReaders.decodeWithPending(
          decoder, pending, bytes, byteStart, rawAt);

        pending = decoded.pending;

        if (decoded.text !== '') {
          tally.add(decoded.text);
          yield decoded.text;
        }

        if (decoded.problem !== null) {
          throw FlanSyntaxError.invalidUtf8(
            origin.byte + decoded.problem,
            { path, line: tally.line, column: tally.column });
        }
      }
    }

    return parser.parseOne(textChunks(), path, { origin });
  }

  /**
   * Decodes zero-copy chunks from `RewindableState.#blocks` for the same-vat
   * fast path.
   *
   * @param {import('@this/std-core').RewindableState} state The state.
   * @param {FastSeries} series The active series.
   * @param {?string} path Stream name for errors, or `null`.
   * @yields {string} Non-empty decoded text chunks.
   */
  static *textChunksFast(state, series, path) {
    const decoder = new Utf8Decoder(path);
    let   pending = StreamReaders.EMPTY_BYTES;
    let   chars   = 0;
    let   piece   = StreamReaders.FIRST_PIECE_SIZE;

    for (;;) {
      if (series.chunks.length !== 0) {
        StreamReaders.#releaseSeriesChunks(
          state, series, series.reader.rewindFloor);
      }

      const at   = series.fed - series.bytes;
      const view = state.peekAt(at, piece, path);

      if (view === null) {
        try {
          decoder.finish();
        } catch (e) {
          if (e instanceof FlanSyntaxError) {
            throw state.utf8ErrorAt(decoder.byteOffset - series.bytes, path);
          }

          throw e;
        }

        return;
      }

      const byteStart = decoder.byteOffset;

      series.fed += view.length;
      piece       = Math.min(piece * 2, StreamReaders.BLOCK_SIZE);

      const decoded = StreamReaders.decodeWithPending(
        decoder, pending, view, byteStart, series.fed);

      pending = decoded.pending;

      if (decoded.text !== '') {
        series.chunks.push({
          text:      decoded.text,
          charStart: chars,
          charEnd:   chars + decoded.text.length,
          byteStart,
          byteEnd:   decoder.byteOffset
        });
        chars += decoded.text.length;
        yield decoded.text;
      }

      if (decoded.problem !== null) {
        throw state.utf8ErrorAt(decoded.problem - series.bytes, path);
      }
    }
  }

  /**
   * Computes how many UTF-8 bytes a public-path value read consumed through
   * `consumedChars`.
   *
   * @param {ReadonlyArray<{ text: string, charStart: number, charEnd: number,
   *   byteStart: number, byteEnd: number }>} chunks Surviving chunks.
   * @param {number} consumedChars Consumed UTF-16 code units from read start.
   * @returns {number} Consumed bytes from read start.
   */
  static #bytesThroughChunks(chunks, consumedChars) {
    let bytes = chunks[0].byteStart;
    let from  = chunks[0].charStart;

    for (const c of chunks) {
      if (c.charEnd <= from) {
        continue;
      } else if ((from === c.charStart) && (consumedChars >= c.charEnd)) {
        bytes = c.byteEnd;
        from  = c.charEnd;
      } else {
        const stop = Math.min(consumedChars, c.charEnd);

        bytes += ((c.byteEnd - c.byteStart) === c.text.length)
          ? (stop - from)
          : StreamReaders.#utf8LengthOf(
            c.text, from - c.charStart, stop - c.charStart);
        from = stop;
      }

      if (from === consumedChars) {
        break;
      }
    }

    return bytes;
  }

  /**
   * Formats a value's description for `FlanRuntimeError.methodResult`.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @returns {string} Human-readable description.
   */
  static #gotText(value) {
    return (value === null)
      ? '`void`'
      : `a value of class \`${value.className}\``;
  }

  /**
   * Pulls the next chunk of bytes for `readWhole` / `readRestText`.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {?string} path Stream name for errors, or `null`.
   * @returns {?Uint8Array} Non-empty bytes, or `null` at EOF.
   */
  static #nextWholeBytes(stream, path) {
    if (stream instanceof FabricRewindableInputStream) {
      const state = stream.rewindState;
      const view  = state.peekAt(0, StreamReaders.BLOCK_SIZE, path);

      if (view === null) {
        return null;
      }

      // Copy out before `consume()` may trim the block (only needed if the
      // caller retains slices; here `decodeWithPending` consumes `view`
      // synchronously before the next pull, so consume right after returning
      // or copy when unmarked? Wait: `consume()` drops the block from
      // `#blocks`, while JS GC keeps the `Uint8Array` alive until `view` is
      // no longer referenced — zero-copy AND safe!).
      state.consume(view.length);

      return view;
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(path);

      const blob = stream.state.readSomeBlob(StreamReaders.BLOCK_SIZE, path);

      return (blob === null) ? null : blob.value;
    }

    return StreamReaders.readSome(stream, StreamReaders.BLOCK_SIZE);
  }

  /**
   * Determines the starting error-location origin for a `.readToEnd()` call:
   * `RewindableInputStream`'s `origin`, `{ 0, 1, 1 }` for a plain
   * `InputStream`, or `get location` (falling back to `{ 0, 1, 1 }` on
   * `ClassLacksMethod` / `ObjectLacksMethod`) for a `Forwarder`.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {StreamOrigin} Starting origin.
   */
  static #originForWhole(stream) {
    if (stream instanceof FabricRewindableInputStream) {
      stream.rewindState.checkOpen(stream.name);

      return stream.rewindState.origin;
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(stream.name);

      return { byte: 0, line: 1, column: 1, afterCR: false };
    }

    try {
      const raw = stream.forward(
        'get location', [], StreamReaders.#NO_KEYWORDS);

      return StreamReaders.#validateLocation(raw);
    } catch (e) {
      if ((e instanceof FlanRuntimeError)
          && ((e.problem?.name === 'ClassLacksMethod')
            || (e.problem?.name === 'ObjectLacksMethod'))) {
        return { byte: 0, line: 1, column: 1, afterCR: false };
      }

      throw e;
    }
  }

  /**
   * Same-vat fast path for `readSplit` on a `FabricRewindableInputStream`.
   *
   * @param {FabricRewindableInputStream} stream The stream.
   * @param {boolean} newline Whether breaks are newlines rather than null.
   * @param {boolean} terminated Whether each string includes its break.
   * @returns {?string} The string, or `null` (`void`) at EOF.
   */
  static #readSplitFast(stream, newline, terminated) {
    const state   = stream.rewindState;
    const path    = stream.name;

    state.checkOpen(path);

    const origin  = state.origin;
    const decoder = new Utf8Decoder(path);
    const tally   = LineTally.startingAt(origin);
    const max     = StringUtil.MAX_LENGTH;
    const pieces  = [];
    let   pending = StreamReaders.EMPTY_BYTES;
    let   rawAt   = 0;
    let   length  = 0;

    const decodeSlice = (/** @type {Uint8Array} */ slice) => {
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
          origin.byte + decoded.problem,
          { path, line: tally.line, column: tally.column });
      }
    };

    const finish = () => {
      try {
        decoder.finish();
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          throw FlanSyntaxError.invalidUtf8(
            origin.byte + decoder.byteOffset,
            { path, line: tally.line, column: tally.column });
        }

        throw e;
      }

      return pieces.join('');
    };

    for (;;) {
      const view = state.peekAt(0, StreamReaders.BLOCK_SIZE, path);

      if (view === null) {
        if ((rawAt === 0) && (pieces.length === 0)) {
          return null;
        }

        return finish();
      }

      const at = StreamReaders.indexOfBreak(view, newline);

      if (at < 0) {
        decodeSlice(view);
        state.consume(view.length);
        continue;
      }

      const isCR = newline && (view[at] === 0x0d);

      if (isCR && ((at + 1) === view.length)) {
        decodeSlice(terminated ? view : view.subarray(0, at));
        state.consume(view.length);

        const next = state.peekAt(0, 1, path);

        if ((next !== null) && (next[0] === 0x0a)) {
          if (terminated) {
            decodeSlice(next);
          }

          state.consume(1);
        }

        return finish();
      }

      const isPair      = isCR && (view[at + 1] === 0x0a);
      const breakLength = isPair ? 2 : 1;
      const consumed    = at + breakLength;

      decodeSlice(view.subarray(0, terminated ? consumed : at));
      state.consume(consumed);

      return finish();
    }
  }

  /**
   * Releases chunks before `floor` in a fast-path series so `RewindableState`
   * drops old blocks during a huge value.
   *
   * @param {import('@this/std-core').RewindableState} state The state.
   * @param {FastSeries} series The series.
   * @param {number} floor Parser's `rewindFloor`, in UTF-16 code units.
   */
  static #releaseSeriesChunks(state, series, floor) {
    const chunks = series.chunks;
    let   last   = -1;

    while (((last + 1) < chunks.length)
        && (chunks[last + 1].charEnd <= floor)) {
      last++;
    }

    if (last < 0) {
      return;
    }

    for (let i = 0; i <= last; i++) {
      const chunk = chunks[i];
      const delta = chunk.byteEnd - series.bytes;

      if (delta > 0) {
        const text = (chunk.byteStart === series.bytes) ? chunk.text : null;

        state.consume(delta, text);
        series.bytes = chunk.byteEnd;
      }
    }

    series.chars = chunks[last].charEnd;
    StreamReaders.dropConsumedSeries(series);
  }

  /**
   * Computes the UTF-8 byte length of `text[from .. to)`.
   *
   * @param {string} text Valid UTF-16 text.
   * @param {number} from Start index (not splitting a surrogate pair).
   * @param {number} to End index (not splitting a surrogate pair).
   * @returns {number} UTF-8 byte length.
   */
  static #utf8LengthOf(text, from, to) {
    let bytes = 0;

    for (let i = from; i < to; i++) {
      const c = text.charCodeAt(i);

      if (c < 0x80) {
        bytes++;
      } else if (c < 0x800) {
        bytes += 2;
      } else if ((c >= 0xd800) && (c <= 0xdfff)) {
        bytes += 2;
      } else {
        bytes += 3;
      }
    }

    return bytes;
  }

  /**
   * Validates the record returned by `.location`.
   *
   * @param {?BaseFabricValue} raw The raw return value.
   * @returns {StreamOrigin} Validated origin.
   */
  static #validateLocation(raw) {
    const expected = 'a `Record` with `byte`, `line`, and `column`';

    if (!(raw instanceof FabricRecord)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, StreamReaders.#gotText(raw));
    }

    const byteVal = raw.getElseNull('byte');
    const lineVal = raw.getElseNull('line');
    const colVal  = raw.getElseNull('column');

    if (!(byteVal instanceof FabricInt)
        || !(lineVal instanceof FabricInt)
        || !(colVal instanceof FabricInt)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, 'a `Record` with non-`Int` fields');
    }

    const byte   = byteVal.value;
    const line   = lineVal.value;
    const column = colVal.value;
    const max    = BigInt(Number.MAX_SAFE_INTEGER);

    if ((byte < 0n) || (byte > max) || (line < 1n) || (line > max)
        || (column < 1n) || (column > max)) {
      throw FlanRuntimeError.methodResult(
        'get location', expected, 'a `Record` with out-of-range fields');
    }

    return {
      byte:    Number(byte),
      line:    Number(line),
      column:  Number(column),
      afterCR: false
    };
  }

  static {
    Object.freeze(this);
  }
}
