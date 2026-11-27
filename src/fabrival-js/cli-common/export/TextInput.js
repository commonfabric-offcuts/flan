import { FabrivalRuntimeError, StringUtil, Utf8Decoder } from '@this/fabrival';

/**
 * Text read by a command-line tool: an open input decoded as UTF-8 into
 * chunks of text, and chunks collected into one string. The tools read
 * their inputs, and the files their options name, this way.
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
   * Checks the length of text that is to be one string, as gathered so far.
   *
   * @param {number} length The length, in UTF-16 code units.
   * @throws {FabrivalRuntimeError} Thrown if it is longer than a string can
   *   be (`StringUtil.MAX_LENGTH`).
   */
  static checkTextLength(length) {
    if (length > StringUtil.MAX_LENGTH) {
      throw FabrivalRuntimeError.textTooLong(StringUtil.MAX_LENGTH);
    }
  }

  /**
   * Joins the pieces of text that is to be one string, as gathered by a
   * caller that has checked their length so far.
   *
   * @param {Array<string>} pieces The pieces.
   * @param {number} length Their total length.
   * @returns {string} The text.
   * @throws {FabrivalRuntimeError} Thrown if it is longer than a string can
   *   be.
   */
  static joined(pieces, length) {
    TextInput.checkTextLength(length);

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Reads an open input to its end, decoding it as UTF-8, a chunk at a time,
   * each chunk as soon as it has been read; reads the next chunk only when
   * the caller asks for more text, so a parser consuming the chunks reads
   * the input only as far as it needs, until the input ends; then closes it.
   * For an invalid byte sequence, throws the decoder's syntax error, for the
   * caller to report like any other.
   *
   * @param {{ read: Function, close: Function }} input The open input.
   * @param {string} name How the input is named in error messages.
   * @yields {string} Each non-empty chunk of decoded text.
   */
  static *readChunks(input, name) {
    const decoder = new Utf8Decoder(name);
    const buffer  = new Uint8Array(TextInput.#READ_CHUNK_SIZE);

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
   * Collects text, which may arrive in chunks, into one string.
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
      TextInput.checkTextLength(length);
      chunks.push(next.value);
    }

    return TextInput.joined(chunks, length);
  }

  static {
    Object.freeze(this);
  }
}
