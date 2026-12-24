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
   * Reads the whole rest of an input stream (or forwarder) as UTF-8 text. The
   * input is read to its end even past an invalid byte sequence, unless its
   * text is longer than a string can be.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {{ origin: StreamOrigin, text: string }} The decoded text
   *   (possibly empty), and where in the stream it starts.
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
   * @returns {{ origin: StreamOrigin, text: string }} The decoded text, and
   *   where in the stream it starts.
   */
  static #readRestText(stream) {
    const origin = WholeStreamReader.#originForWhole(stream);
    let   bytes  = WholeStreamReader.#nextWholeBytes(stream);

    if ((bytes !== null) && (stream instanceof FabricForwarder)) {
      origin.afterCR = StreamProtocol.detectAfterCR(stream, origin, bytes);
    }

    const collector = new TextCollector(origin, stream.sourceName);

    while (bytes !== null) {
      collector.appendOfWhole(bytes);
      bytes = WholeStreamReader.#nextWholeBytes(stream);
    }

    return { origin, text: collector.finish() };
  }

  /**
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @param {StreamParser} parser The format's parser.
   * @returns {BaseFabricValue} The value.
   */
  static #readWhole(stream, parser) {
    const path   = stream.sourceName;
    const origin = WholeStreamReader.#originForWhole(stream);

    /** @type {?Uint8Array} */
    let firstBytes  = null;
    let pulledFirst = false;

    if ((stream instanceof FabricForwarder)
        && (origin.byte > 0)
        && (origin.column === 1)) {
      firstBytes  = WholeStreamReader.#nextWholeBytes(stream);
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
      const decoder = new Utf8Decoder();
      const tally   = LineTally.startingAt(origin);

      for (;;) {
        let bytes;

        if (pulledFirst) {
          bytes       = firstBytes;
          firstBytes  = null;
          pulledFirst = false;
        } else {
          bytes = WholeStreamReader.#nextWholeBytes(stream);
        }

        const text = (bytes === null)
          ? decoder.finish()
          : decoder.decode(bytes);

        if (text !== '') {
          tally.add(text);
          yield text;
        }

        if (decoder.problemOffset !== null) {
          throw FlanSyntaxError.invalidUtf8(
            origin.byte + decoder.problemOffset,
            { path, line: tally.line, column: tally.column });
        } else if (bytes === null) {
          return;
        }
      }
    }

    return parser.parseOne(textChunks(), path, { origin });
  }

  /**
   * Pulls the next chunk of bytes for `readWhole` / `readRestText`.
   *
   * @param {FabricInputStream|FabricForwarder} stream The stream.
   * @returns {?Uint8Array} Non-empty bytes, or `null` at EOF.
   */
  static #nextWholeBytes(stream) {
    const { name } = stream;

    if (stream instanceof FabricRewindableInputStream) {
      const state = stream.rewindState;
      const view  = state.peekAt(0, StreamProtocol.BLOCK_SIZE, name);

      if (view === null) {
        return null;
      }

      state.consume(view.length);

      return view;
    } else if (stream instanceof FabricInputStream) {
      stream.state.checkOpen(name);

      const blob = stream.state.readSomeBlob(StreamProtocol.BLOCK_SIZE, name);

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
