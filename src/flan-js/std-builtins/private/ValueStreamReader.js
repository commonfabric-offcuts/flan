import { FlanSyntaxError } from '@this/error';
import { LineTally, Utf8Decoder } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/**
 * @typedef {import('@this/std-core').FabricRewindableInputStream}
 *   FabricRewindableInputStream
 */
/** @typedef {import('@this/std-core').RewindableState} RewindableState */
/** @typedef {import('#p/StreamProtocol').PublicMark} PublicMark */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */
/**
 * @typedef {{ text: string, charStart: number, charEnd: number,
 *   byteStart: number, byteEnd: number }} TextChunk
 */
/**
 * @typedef {{ parser: StreamParser, path: ?string, reader: *,
 *   chunks: Array<TextChunk>, chars: number, bytes: number, fed: number,
 *   at: number, rev: number, originBytes: number }} FastSeries
 */

/**
 * @typedef {{ marks: Array<PublicMark>, releasedFirst: boolean }} PublicPending
 * Tracking state passed by `FabricFormatReader` into {@link #readNextPublic}
 * so that if `Ctrl-C` skips `finally`, the next `.read()` can rewind and
 * release the leaked mark (when no prefix chunk was permanently consumed) or
 * release remaining marks and close the stream (when interrupted mid-value).
 */
/**
 * Value-series reading over `RewindableInputStream` and `Forwarder` streams:
 * rolling-mark public-method reading ({@link #readNextPublic}) and the
 * zero-copy same-vat fast-path chunk generator ({@link #textChunksFast}) used
 * by `FabricFormatReader`.
 */
export class ValueStreamReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Computes UTF-8 bytes through `chars` in a fast-path series.
   *
   * @param {FastSeries} series The series.
   * @param {number} chars Consumed UTF-16 code units from series start.
   * @returns {number} Consumed bytes from series start.
   */
  static bytesThroughSeries(series, chars) {
    return ValueStreamReader.#bytesThroughChunks(
      series.chunks, series.chars, series.bytes, chars);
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
   * Reads the next value of a series using ONLY public stream/mark methods
   * (rolling per-chunk marks). Used for `Forwarder` streams and exposed for
   * tests comparing the shortcut against the public path.
   *
   * @param {FabricRewindableInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @param {?PublicPending} [pending] Optional interruption-recovery tracker.
   * @returns {?BaseFabricValue} The value, or `null` (`void`) at EOF.
   */
  static readNextPublic(stream, parser, pending = null) {
    const path   = stream.name;
    const origin = StreamProtocol.getLocation(stream);

    /**
     * @type {Array<{ mark: PublicMark, rawStart: number, rawEnd: number,
     *   text: string, charStart: number, charEnd: number, byteStart: number,
     *   byteEnd: number }>}
     */
    const chunks = [];

    /** @type {?{ mark: PublicMark, bytes: Uint8Array }} */
    let pendingFirst  = null;
    let reader        = null;
    let failed        = false;
    let releasedFirst = false;

    const trackMark = (/** @type {PublicMark} */ m) => {
      if (pending !== null) {
        pending.marks.push(m);
      }
    };

    const untrackFirstMark = () => {
      if ((pending !== null) && (pending.marks.length !== 0)) {
        pending.marks.shift();
      }
    };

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

        releasedFirst = true;

        if (pending !== null) {
          pending.releasedFirst = true;
        }

        c.mark.release();
        untrackFirstMark();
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

      if (pending !== null) {
        pending.marks.length = 0;
      }
    };

    /**
     * Yields decoded UTF-8 chunks pulled via `mark()` + `readSome()`.
     *
     * @yields {string} Non-empty decoded text chunks.
     */
    function* textChunks() {
      const decoder = new Utf8Decoder(path);
      const tally   = LineTally.startingAt(origin);
      let   pendingBytes = StreamProtocol.EMPTY_BYTES;
      let   rawAt   = 0;
      let   chars   = 0;
      let   piece   = StreamProtocol.FIRST_PIECE_SIZE;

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
          mark = StreamProtocol.mark(stream);
          trackMark(mark);

          try {
            bytes = StreamProtocol.readSome(stream, piece);
          } catch (e) {
            try {
              mark.release();
            } catch {
              // Preserve the original read error.
            }

            if (pending !== null) {
              pending.marks.pop();
            }

            throw e;
          }
        }

        if (bytes === null) {
          mark.release();

          if (pending !== null) {
            pending.marks.pop();
          }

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
        piece = Math.min(piece * 2, StreamProtocol.BLOCK_SIZE);

        const decoded = StreamProtocol.decodeWithPending(
          decoder, pendingBytes, bytes, byteStart, rawEnd);

        pendingBytes = decoded.pending;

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
      const firstMark = StreamProtocol.mark(stream);

      trackMark(firstMark);

      let firstBytes;

      try {
        firstBytes = StreamProtocol.readSome(
          stream, StreamProtocol.FIRST_PIECE_SIZE);
      } catch (e) {
        try {
          firstMark.release();
        } catch {
          // Preserve the original read error.
        }

        untrackFirstMark();
        throw e;
      }

      if (firstBytes === null) {
        firstMark.release();
        untrackFirstMark();

        return null;
      }

      pendingFirst   = { mark: firstMark, bytes: firstBytes };
      origin.afterCR = StreamProtocol.detectAfterCR(stream, origin, firstBytes);
      reader         = new (/** @type {*} */ (parser))(
        textChunks(), path, { origin });

      const value = reader.parseNext();

      if (chunks.length === 0) {
        return value;
      }

      const consumedBytes = ValueStreamReader.#bytesThroughChunks(
        chunks, chunks[0].charStart, chunks[0].byteStart,
        reader.consumedLength);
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
          StreamProtocol.readBytesExact(stream, advance);
        }
      }

      return value;
    } catch (e) {
      failed = true;

      if (!StreamProtocol.isOrdinaryError(e) && !releasedFirst) {
        const startMark = pendingFirst?.mark ?? chunks[0]?.mark ?? null;

        if (startMark !== null) {
          try {
            startMark.rewind();
          } catch {
            // Preserve the original failure.
          }
        }
      }

      throw e;
    } finally {
      releaseRemaining();
    }
  }

  /**
   * Decodes zero-copy chunks from `RewindableState.#blocks` for the same-vat
   * fast path.
   *
   * @param {RewindableState} state The state.
   * @param {FastSeries} series The active series.
   * @param {?string} path Stream name for errors, or `null`.
   * @param {?(() => void)} [onMidItem] Optional hook invoked just before prefix
   *   chunks of a large value are permanently consumed mid-value.
   * @yields {string} Non-empty decoded text chunks.
   */
  static *textChunksFast(state, series, path, onMidItem = null) {
    const decoder = new Utf8Decoder(path);
    let   pending = StreamProtocol.EMPTY_BYTES;
    let   chars   = 0;
    let   piece   = StreamProtocol.FIRST_PIECE_SIZE;

    for (;;) {
      if (series.chunks.length !== 0) {
        ValueStreamReader.#releaseSeriesChunks(
          state, series, series.reader.rewindFloor, onMidItem);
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
      piece       = Math.min(piece * 2, StreamProtocol.BLOCK_SIZE);

      const decoded = StreamProtocol.decodeWithPending(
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
   * Computes how many UTF-8 bytes a series or public read consumed through
   * `targetChars`, starting from `(startChars, startBytes)`.
   *
   * @param {ReadonlyArray<TextChunk>} chunks Surviving chunks.
   * @param {number} startChars Starting UTF-16 code unit offset.
   * @param {number} startBytes Starting UTF-8 byte offset.
   * @param {number} targetChars Target UTF-16 code unit offset.
   * @returns {number} UTF-8 byte offset at `targetChars`.
   */
  static #bytesThroughChunks(chunks, startChars, startBytes, targetChars) {
    let bytes = startBytes;
    let from  = startChars;

    for (const c of chunks) {
      if (c.charEnd <= from) {
        continue;
      } else if ((from === c.charStart) && (targetChars >= c.charEnd)) {
        bytes = c.byteEnd;
        from  = c.charEnd;
      } else {
        const stop = Math.min(targetChars, c.charEnd);

        bytes += ((c.byteEnd - c.byteStart) === c.text.length)
          ? (stop - from)
          : ValueStreamReader.#utf8LengthOf(
            c.text, from - c.charStart, stop - c.charStart);
        from = stop;
      }

      if (from === targetChars) {
        break;
      }
    }

    return bytes;
  }

  /**
   * Releases chunks before `floor` in a fast-path series so `RewindableState`
   * drops old blocks during a huge value.
   *
   * @param {RewindableState} state The state.
   * @param {FastSeries} series The series.
   * @param {number} floor Parser's `rewindFloor`, in UTF-16 code units.
   * @param {?(() => void)} onMidItem Optional hook called before consuming.
   */
  static #releaseSeriesChunks(state, series, floor, onMidItem) {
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

        onMidItem?.();
        state.consume(delta, text);
        series.bytes = chunk.byteEnd;
      }
    }

    series.chars = chunks[last].charEnd;
    ValueStreamReader.dropConsumedSeries(series);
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

  static {
    Object.freeze(this);
  }
}
