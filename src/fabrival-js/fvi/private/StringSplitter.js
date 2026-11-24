import {
  FabricString, FabrivalRuntimeError, StringUtil
} from '@this/fabrival';

/**
 * The splitting of `string` input into its strings, and the gathering of text
 * that is to be one string, checking its length as it grows. A class of
 * static methods only.
 */
export class StringSplitter {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Checks the length of text that is to be one string (a whole input, one of
   * its lines, or a program) as it is gathered, so that we throw for text that
   * is too long as soon as we find it to be, before reading more of it.
   *
   * @param {number} length The length of the text so far.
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
    StringSplitter.checkTextLength(length);

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Splits `string` input into its strings, per the separator variant, each
   * produced as soon as it is complete. With a `-separated` variant the
   * strings are what lie between separators, so an empty input is one empty
   * string and a trailing separator ends a final empty one; the separators
   * are not part of any string. With a `-terminated` variant each string
   * ends with its terminator and includes it, exactly as read, so that the
   * strings, concatenated, are the input: an empty input is no strings at
   * all, and text after the last terminator is a final string which has
   * none. A newline is `\n`, `\r`, or `\r\n`; a null is the character
   * `U+0000`.
   *
   * @param {string|Iterator<string>} text The text, or its chunks.
   * @param {string} separator The separator variant, one of
   *   `ReadFormat.SPLIT_VARIANTS`.
   * @yields {FabricString} Each string.
   */
  static *split(text, separator) {
    const newline    = separator.startsWith('newline');
    const terminated = separator.endsWith('terminated');
    const chunks     = (typeof text === 'string')
      ? [text][Symbol.iterator]()
      : text;

    // Each piece the splitter yields ended at a separator, and is a string
    // (which includes the separator, with a `-terminated` variant). What it
    // returns is the text after the final separator (or the whole of a
    // separator-free text): a string in its own right with a `-separated`
    // variant, and with a `-terminated` one unless it is empty.
    const pieces = StringSplitter.#pieces(chunks, newline, terminated);

    for (;;) {
      const { value: piece, done } = pieces.next();

      if (done) {
        if (!(terminated && (piece === ''))) {
          yield new FabricString(piece);
        }

        return;
      }

      yield new FabricString(piece);
    }
  }

  /**
   * Finds a character in a string, from a position on.
   *
   * @param {string} text The string.
   * @param {string} char The character.
   * @param {number} from The position to search from.
   * @returns {number} The index of the character, or `Infinity` if the
   *   string has none from the position on.
   */
  static #indexOf(text, char, from) {
    const result = text.indexOf(char, from);

    return (result === -1) ? Infinity : result;
  }

  /**
   * Splits chunks of text at each separator, yielding each piece as soon as
   * the separator which ends it has been read, and then returning the piece
   * after the last separator (which is empty when the text ends with a
   * separator, and the whole text when it holds none). A `\r\n` is one
   * separator, even across a chunk boundary. Each chunk is searched once,
   * and a piece that spans chunks is joined once, so the time taken is in
   * proportion to the length of the text, however long its pieces.
   *
   * When the separators are kept, each piece yielded ends with the separator
   * which ended it, as read. A piece ended by a `\r` which is the last
   * character of its chunk is then not yielded until the next chunk (or the
   * end of the text) says whether a `\n` completes the separator.
   *
   * @param {Iterator<string>} chunks The chunks.
   * @param {boolean} newline Whether the separator is a newline (else a
   *   null).
   * @param {boolean} keep Whether each piece yielded includes its separator.
   * @yields {string} Each piece which a separator ends.
   * @returns {Iterator<string, string>} The generator, whose
   *   return value is the piece after the last separator.
   */
  static *#pieces(chunks, newline, keep) {
    // The text of the current piece, from the chunks searched so far, and
    // its length.
    let parts  = [];
    let length = 0;
    // Whether the last chunk ended with a carriage return, whose newline (if
    // it is a pair) would be at the start of the next chunk.
    let afterCR = false;

    for (let next = chunks.next(); !next.done; next = chunks.next()) {
      const chunk = next.value;
      let   start = (afterCR && (chunk[0] === '\n')) ? 1 : 0;

      if (afterCR && keep && (chunk.length !== 0)) {
        // The piece held back for this chunk, now with its whole separator.
        if (start === 1) {
          parts.push('\n');
          length++;
        }

        yield StringSplitter.joined(parts, length);
        parts  = [];
        length = 0;
      }

      if (chunk.length !== 0) {
        afterCR = false;
      }

      let nextNewline = StringSplitter.#indexOf(chunk, newline ? '\n' : '\0', start);
      let nextReturn  = newline ? StringSplitter.#indexOf(chunk, '\r', start) : Infinity;

      for (;;) {
        const at = Math.min(nextNewline, nextReturn);

        if (at === Infinity) {
          break;
        }

        // Where the separator ends: past the `\n` of a `\r\n` in this chunk.
        // A `\r` which ends the chunk may yet be the first of a pair.
        const pair = (at === nextReturn) && (chunk[at + 1] === '\n');
        const end  = at + (pair ? 2 : 1);
        const held = (at === nextReturn) && !pair && (end === chunk.length);

        parts.push(chunk.slice(start, keep ? end : at));
        length += (keep ? end : at) - start;
        start   = end;

        if (held) {
          afterCR = true;
        }

        if (!(held && keep)) {
          yield StringSplitter.joined(parts, length);
          parts  = [];
          length = 0;
        }

        // We search again for a kind of separator only once `start` has
        // passed the last one found, so that we search the chunk once for
        // each kind of separator.
        if (nextNewline < start) {
          nextNewline = StringSplitter.#indexOf(chunk, newline ? '\n' : '\0', start);
        }

        if (nextReturn < start) {
          nextReturn = StringSplitter.#indexOf(chunk, '\r', start);
        }
      }

      if (start < chunk.length) {
        length += chunk.length - start;
        StringSplitter.checkTextLength(length);
        parts.push(chunk.slice(start));
      }
    }

    if (afterCR && keep) {
      // The text ended with the `\r` of the piece held back.
      yield StringSplitter.joined(parts, length);

      return '';
    }

    return StringSplitter.joined(parts, length);
  }

  static {
    Object.freeze(this);
  }
}
