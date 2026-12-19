import { FlanSyntaxError } from '@this/error';
import {
  ActiveReads, FabricForwarder, FabricInputStream, FabricRewindableInputStream
} from '@this/std-core';
import { LineTally, Utf8Decoder } from '@this/util';

import { StreamProtocol } from '#p/StreamProtocol';
import { TextCollector } from '#p/TextCollector';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/StreamProtocol').StreamOrigin} StreamOrigin */
/** @typedef {import('#x/FabricDataFormat').StreamParser} StreamParser */

/**
 * Whole-stream reading for `.readToEnd()` on plain `InputStream`,
 * `RewindableInputStream`, and `Forwarder` streams (value formats, `flanCode`,
 * and `string`).
 */
export class WholeStreamReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Reads the whole rest of an input stream (or forwarder) as UTF-8 text.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {string} The decoded text (possibly empty).
   */
  static readRestText(stream) {
    if (ActiveReads.active) {
      return WholeStreamReader.#runTracked(
        stream, () => WholeStreamReader.#readRestText(stream));
    }

    return WholeStreamReader.#readRestText(stream);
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
    if (ActiveReads.active) {
      return WholeStreamReader.#runTracked(
        stream, () => WholeStreamReader.#readWhole(stream, parser));
    }

    return WholeStreamReader.#readWhole(stream, parser);
  }

  /**
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {string} The decoded text.
   */
  static #readRestText(stream) {
    const path      = stream.name;
    const origin    = WholeStreamReader.#originForWhole(stream);
    const collector = new TextCollector(origin, path);
    let   first     = true;

    for (;;) {
      const bytes = WholeStreamReader.#nextWholeBytes(stream, path);

      if (bytes === null) {
        return collector.finish();
      }

      if (first) {
        first = false;

        if ((stream instanceof FabricForwarder)
            && StreamProtocol.detectAfterCR(stream, origin, bytes)) {
          collector.setAfterCR();
        }
      }

      collector.append(bytes);
    }
  }

  /**
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {BaseFabricValue} The value.
   */
  static #readWhole(stream, parser) {
    const path   = stream.name;
    const origin = WholeStreamReader.#originForWhole(stream);

    /** @type {?Uint8Array} */
    let firstBytes  = null;
    let pulledFirst = false;

    if ((stream instanceof FabricForwarder)
        && (origin.byte > 0)
        && (origin.column === 1)) {
      firstBytes  = WholeStreamReader.#nextWholeBytes(stream, path);
      pulledFirst = true;

      if (firstBytes !== null) {
        origin.afterCR = StreamProtocol.detectAfterCR(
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
      let   pending = StreamProtocol.EMPTY_BYTES;
      let   rawAt   = 0;

      for (;;) {
        let bytes;

        if (pulledFirst) {
          bytes       = firstBytes;
          firstBytes  = null;
          pulledFirst = false;
        } else {
          bytes = WholeStreamReader.#nextWholeBytes(stream, path);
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

        const decoded = StreamProtocol.decodeWithPending(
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
   * Pulls the next chunk of bytes for `readWhole` / `readRestText`.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {?string} path Stream name for errors, or `null`.
   * @returns {?Uint8Array} Non-empty bytes, or `null` at EOF.
   */
  static #nextWholeBytes(stream, path) {
    if (stream instanceof FabricRewindableInputStream) {
      const state = stream.rewindState;
      const view  = state.peekAt(0, StreamProtocol.BLOCK_SIZE, path);

      if (view === null) {
        return null;
      }

      state.consume(view.length);

      return view;
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(path);

      const blob = stream.state.readSomeBlob(StreamProtocol.BLOCK_SIZE, path);

      return (blob === null) ? null : blob.value;
    }

    return StreamProtocol.readSome(stream, StreamProtocol.BLOCK_SIZE);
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

    return StreamProtocol.getLocationElseDefault(stream);
  }

  /**
   * Runs `fn` under {@link ActiveReads} when `stream` is a rewindable wrapper
   * or a `Forwarder` (plain `InputStream`s such as `stdin` stay open).
   *
   * @template T
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {() => T} fn The reading work.
   * @returns {T} What `fn` returns.
   */
  static #runTracked(stream, fn) {
    if ((stream instanceof FabricRewindableInputStream)
        || (stream instanceof FabricForwarder)) {
      return ActiveReads.run(
        { abortFromInterrupt: () => StreamProtocol.abortStream(stream) }, fn);
    }

    return fn();
  }

  static {
    Object.freeze(this);
  }
}
