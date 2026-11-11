import { FabrivalRuntimeError } from '@this/error';
import { StackOverflow, StringUtil } from '@this/util';

import { IntfOutputSink } from '#x/IntfOutputSink';
import { SpanKind } from '#x/SpanKind';

/**
 * An output sink that collects plain text: the unstyled path, which ignores
 * each piece's kind and appends its text to a single string. A string holds
 * at most `@this/util`'s `StringUtil.MAX_LENGTH` code units, and text which
 * is longer is refused, as a value that cannot be written: as the engine
 * refuses to make it, or when it is asked for, whichever comes first.
 *
 * @implements {IntfOutputSink}
 */
export class TextSink {
  /** @type {string} The text so far. */
  #text = '';

  /**
   * @type {number} The longest the text may be: `StringUtil.MAX_LENGTH` as
   * it was when this instance was made.
   */
  #maxLength = StringUtil.MAX_LENGTH;

  // @defaultConstructor

  /**
   * @returns {string} The text so far.
   * @throws {FabrivalRuntimeError} Thrown if it is longer than
   *   `StringUtil.MAX_LENGTH`.
   */
  get text() {
    if (this.#text.length > this.#maxLength) {
      throw FabrivalRuntimeError.cannotWriteTooLong(this.#maxLength);
    }

    return this.#text;
  }

  /**
   * Appends a piece of text. The text never contains a newline; a line end
   * is written with {@link #newline}.
   *
   * @param {SpanKind} kind_unused The text's kind, which plain text has no
   *   use for.
   * @param {string} text The text.
   */
  emit(kind_unused, text) {
    // The text is checked against the limit when it is asked for, rather
    // than piece by piece; an engine refuses the concatenation (which can
    // throw nothing else) as soon as it passes the engine's own bound.
    try {
      this.#text += text;
    } catch (e) {
      throw this.#refusal(e);
    }
  }

  /**
   * Ends a line and indents the next.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   */
  newline(indentation) {
    try {
      this.#text += '\n';
      this.#text += indentation;
    } catch (e) {
      throw this.#refusal(e);
    }
  }

  /**
   * Gets what to throw for an error from appending text: the engine's
   * refusal of the string, a `RangeError`, is a value that cannot be
   * written; anything else, the engine's stack overflow (also a
   * `RangeError`; see `StackOverflow`) included, is itself.
   *
   * @param {*} error The error.
   * @returns {*} What to throw.
   */
  #refusal(error) {
    return ((error instanceof RangeError) && !StackOverflow.isOverflow(error))
      ? FabrivalRuntimeError.cannotWriteTooLong(this.#maxLength)
      : error;
  }

  static {
    Object.freeze(this);
  }
}
