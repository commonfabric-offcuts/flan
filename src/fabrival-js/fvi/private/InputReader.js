import {
  FabricString, Fval1Parser, Fvj1Parser, JsonParser, JsoncParser, Utf8Decoder
} from '@this/fabrival';

import { Exit } from '#p/Exit';
import { ReadFormat } from '#p/ReadFormat';
import { StringSplitter } from '#p/StringSplitter';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/fabrival').FabrivalRuntimeError} FabrivalRuntimeError
 */
/** @typedef {import('#p/Source').Source} Source */

/**
 * `fvi`'s reading of input: the text of a source, read and decoded in chunks
 * as it is consumed, and the values it holds, per the read format. A class of
 * static methods only.
 */
export class InputReader {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {number} How many bytes to read from an input at a time. */
  static #READ_CHUNK_SIZE = 65536;

  /**
   * Gets the parser class for a read format.
   *
   * @param {string} format The read format, one of
   *   {@link ReadFormat.FORMATS} other than `string`.
   * @returns {*} The parser class, which has `parseOne()` and
   *   `parseStream()`.
   */
  static parserFor(format) {
    switch (format) {
      case ReadFormat.FVJ1: {
        return Fvj1Parser;
      }

      case ReadFormat.JSON: {
        return JsonParser;
      }

      case ReadFormat.JSONC: {
        return JsoncParser;
      }

      default: {
        return Fval1Parser;
      }
    }
  }

  /**
   * Reads an input in chunks, decoding each as UTF-8 and yielding the text,
   * until the input ends; then closes it. For an invalid byte sequence,
   * throws the decoder's syntax error, for the caller to report like any
   * other.
   *
   * @param {{ read: Function, close: Function }} input The open input.
   * @param {string} name How the input is named in error messages.
   * @yields {string} Each non-empty chunk of decoded text.
   */
  static *readChunks(input, name) {
    const decoder = new Utf8Decoder(name);
    const buffer  = new Uint8Array(InputReader.#READ_CHUNK_SIZE);

    try {
      for (;;) {
        const count = input.read(buffer);

        if (count === 0) {
          break;
        }

        const text = decoder.decode(buffer.subarray(0, count));

        if (text !== '') {
          yield text;
        }
      }

      const rest = decoder.finish();

      if (rest !== '') {
        yield rest;
      }
    } finally {
      input.close();
    }
  }

  /**
   * Gets the text of a source, for a parser: as given for a `--read-value`
   * source, or, for a file or stdin, as an iterator of chunks of text, which
   * reads and decodes the input incrementally as the parser consumes it, so
   * that each value is processed as soon as it has been read. Reports a file
   * that cannot be opened, and ends the run with status 1.
   *
   * @param {object} io The I/O environment.
   * @param {Source} source The source.
   * @returns {string|Iterator<string>} The text, or the chunks.
   */
  static textOf(io, source) {
    if (source.hasText) {
      return source.text;
    }

    let input;

    try {
      input = io.openSource(source.path);
    } catch (e) {
      io.write(2, `fvi: ${source.name}: ${e.message}\n`);
      throw new Exit(1);
    }

    return InputReader.readChunks(input, source.name);
  }

  /**
   * Gets the values of a source, as the read format specifies: the
   * whole text as one value (or one string) with `whole-file`, a series
   * with `multi`, each `--read-value` as exactly one value (or one string); and
   * for `string` with `multi`, the strings the input splits into.
   *
   * @param {string|Iterator<string>} text The source's text, or its chunks.
   * @param {Source} source The source.
   * @param {ReadFormat} readFormat The read format.
   * @returns {Iterable<BaseFabricValue>} The values, produced as they are
   *   read where the format allows.
   */
  static valuesOf(text, source, readFormat) {
    if (readFormat.isString) {
      if (source.oneValue) {
        return [new FabricString(InputReader.wholeTextOf(text))];
      }

      return StringSplitter.split(
        text, /** @type {string} */ (readFormat.separator));
    }

    const parser = InputReader.parserFor(readFormat.format);

    return source.oneValue
      ? [parser.parseOne(text, source.name)]
      : parser.parseStream(text, source.name);
  }

  /**
   * Collects a source's text, which may arrive in chunks, into one string.
   *
   * @param {string|Iterator<string>} text The text, or its chunks.
   * @returns {string} The whole text.
   * @throws {FabrivalRuntimeError} Thrown if the text is longer than a
   *   string can be (`StringUtil.MAX_LENGTH`), as soon as that much of it
   *   has been read.
   */
  static wholeTextOf(text) {
    if (typeof text === 'string') {
      return text;
    }

    const chunks = [];
    let   length = 0;

    for (let next = text.next(); !next.done; next = text.next()) {
      length += next.value.length;
      StringSplitter.checkTextLength(length);
      chunks.push(next.value);
    }

    return StringSplitter.joined(chunks, length);
  }

  static {
    Object.freeze(this);
  }
}
