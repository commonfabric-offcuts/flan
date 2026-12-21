import {
  FlanError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import { LineTally, StringUtil, Utf8Decoder } from '@this/util';

/**
 * Text read by a command-line tool: an open input decoded as UTF-8, a chunk
 * at a time, into one string. The tools read their programs, and the files
 * their options name, this way.
 */
export class TextInput {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} How many bytes to read from an input at a time.
   */
  static #READ_CHUNK_SIZE = 65536;

  /**
   * Reads an open input to its end, decoding it as UTF-8 a chunk at a time,
   * each chunk as soon as it has been read, into one string; then closes it.
   * For an invalid byte sequence, throws the syntax error which locates it,
   * by a count of the text before it that we make only then; for text longer
   * than a string can be, or a read which the input fails, a runtime error
   * (saying, for a read, what the input said: its message, a host error code
   * such as `EIO` for the tools' inputs), for the caller to report like any
   * other.
   *
   * @param {{ read: Function, close: Function }} input The open input.
   * @param {string} name How the input is named in error messages.
   * @returns {string} The text.
   * @throws {FlanSyntaxError} Thrown if the input is not well-formed UTF-8.
   * @throws {FlanRuntimeError} Thrown if the text is longer than a string
   *   can be (`StringUtil.MAX_LENGTH`), as soon as that much of it has been
   *   read, or if a read fails.
   */
  static readText(input, name) {
    const decoder = new Utf8Decoder();
    const buffer  = new Uint8Array(TextInput.#READ_CHUNK_SIZE);
    const pieces  = [];
    let   length  = 0;

    try {
      for (;;) {
        const count = TextInput.#readSome(input, buffer);
        const text  = (count === 0)
          ? decoder.finish()
          : decoder.decode(buffer.subarray(0, count));

        if (decoder.problemOffset !== null) {
          throw TextInput.#invalidUtf8(
            decoder.problemOffset, [...pieces, text], name);
        } else if (text !== '') {
          length += text.length;

          if (length > StringUtil.MAX_LENGTH) {
            throw FlanRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
          }

          pieces.push(text);
        }

        if (count === 0) {
          break;
        }
      }
    } finally {
      input.close();
    }

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Makes the syntax error for an invalid byte sequence, located by a count
   * of the text before it.
   *
   * @param {number} offset The byte offset of the sequence.
   * @param {ReadonlyArray<string>} pieces All the text before it, in order.
   * @param {string} name How the input is named in error messages.
   * @returns {FlanSyntaxError} The error.
   */
  static #invalidUtf8(offset, pieces, name) {
    const tally = new LineTally();

    for (const piece of pieces) {
      tally.add(piece);
    }

    return FlanSyntaxError.invalidUtf8(
      offset, { path: name, line: tally.line, column: tally.column });
  }

  /**
   * Reads some bytes of an open input, making a failed read a runtime error.
   *
   * @param {{ read: Function }} input The open input.
   * @param {Uint8Array} buffer Where to read to.
   * @returns {number} How many bytes were read; `0` at the end.
   * @throws {FlanRuntimeError} Thrown if the read fails.
   */
  static #readSome(input, buffer) {
    try {
      return input.read(buffer);
    } catch (e) {
      if (e instanceof FlanError) {
        throw e;
      }

      throw FlanRuntimeError.cannotRead(
        (e instanceof Error) ? e.message : String(e));
    }
  }

  static {
    Object.freeze(this);
  }
}
