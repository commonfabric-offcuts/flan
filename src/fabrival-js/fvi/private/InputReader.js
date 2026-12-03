import { Exit, TextInput } from '@this/cli-common';
import { FabricDataFormats, FabricString } from '@this/fabrival';

import { ReadFormat } from '#p/ReadFormat';
import { StringSplitter } from '#p/StringSplitter';

/** @typedef {import('@this/fabrival').BaseFabricValue} BaseFabricValue */
/**
 * @typedef {import('@this/fabrival').FabrivalRuntimeError} FabrivalRuntimeError
 */
/** @typedef {import('@this/fabrival').FabricDataFormat} FabricDataFormat */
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

  /**
   * Gets the data format (`core.dataFormats`) of a read format, which `fvi`
   * reads with, so that it reads its input in the formats a program reads
   * in.
   *
   * @param {string} format The read format, one of
   *   {@link ReadFormat.FORMATS} other than `string`.
   * @returns {FabricDataFormat} The data format.
   */
  static dataFormatFor(format) {
    return /** @type {FabricDataFormat} */ (FabricDataFormats.forNameElseNull(
      ReadFormat.dataFormatNameOf(format)));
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

    return TextInput.readChunks(input, source.name);
  }

  /**
   * Gets the values of a source, as the read format specifies, with the data
   * format of that name: the whole text as one value (or one string, or for
   * `flan-code`, one program's AST) with `whole-file`, a series with
   * `multi`, each `--read-value` as exactly one value (or one string); and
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
        return [new FabricString(TextInput.wholeTextOf(text))];
      }

      return StringSplitter.split(
        text, /** @type {string} */ (readFormat.separator));
    }

    const dataFormat = InputReader.dataFormatFor(readFormat.format);

    return source.oneValue
      ? [dataFormat.parseWhole(text, source.name)]
      : /** @type {*} */ (dataFormat.parser).parseStream(text, source.name);
  }

  static {
    Object.freeze(this);
  }
}
