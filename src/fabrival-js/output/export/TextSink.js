import { FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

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
   * Appends text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` specifies. The text is laid out a slice of
   * lines at a time, each slice made in one step and appended as one piece,
   * so that a long payload costs a string node per slice, not one per group.
   *
   * @param {SpanKind} kind_unused The kind of each group, which plain text
   *   has no use for.
   * @param {string} text The text, with nothing between its groups.
   * @param {number} lineLength How many of its characters go on each line,
   *   a multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   */
  emitLines(kind_unused, text, lineLength, groupLength, indentation) {
    // Whole lines per slice, each with its line end and indentation.
    const sliceLength = lineLength * Math.max(1, Math.floor(
      TextSink.#SLICE_LENGTH / (lineLength + 1 + indentation.length)));

    for (let start = 0; start < text.length; start += sliceLength) {
      const end   = Math.min(start + sliceLength, text.length);
      const slice =
        TextSink.#asciiLines(text, start, end, lineLength, groupLength,
          indentation)
        ?? TextSink.#lines(text, start, end, lineLength, groupLength,
          indentation);

      try {
        this.#text += slice;
      } catch (e) {
        throw this.#refusal(e);
      }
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
   * written; anything else is itself.
   *
   * @param {*} error The error.
   * @returns {*} What to throw.
   */
  #refusal(error) {
    return (error instanceof RangeError)
      ? FabrivalRuntimeError.cannotWriteTooLong(this.#maxLength)
      : error;
  }

  //
  // Static members
  //

  /**
   * @type {?{ decode: function(Uint8Array): string }} The host's
   * `TextDecoder`, for the bytes {@link #asciiLines} lays text out in, or
   * `null` if the host has none (every browser, Node, and Deno have one).
   */
  static #DECODER = (typeof globalThis.TextDecoder === 'function')
    ? new globalThis.TextDecoder()
    : null;

  /**
   * @type {number} About how many characters {@link #emitLines} makes at a
   * time, laid out: enough that each slice's fixed cost is small, few enough
   * that a slice's buffer stays small.
   */
  static #SLICE_LENGTH = 64 * 1024;

  /**
   * @type {Uint8Array} The buffer {@link #asciiLines} lays text out in,
   * big enough for any slice of about {@link #SLICE_LENGTH} characters laid
   * out; a slice that needs more (a single line, with a long indentation)
   * gets a buffer of its own.
   */
  static #SCRATCH = new Uint8Array(2 * TextSink.#SLICE_LENGTH);

  /**
   * Lays a slice of text out in lines and groups, as {@link #emitLines}
   * writes it, in one step: the characters go into a buffer of bytes, with
   * the line ends, indentation, and spaces between them, and the buffer is
   * decoded as one string. That works only for ASCII text, in which each
   * character is one byte.
   *
   * @param {string} text The text.
   * @param {number} start The index of the slice's first character, the
   *   start of a line.
   * @param {number} end The index just past its last.
   * @param {number} lineLength How many characters go on each line.
   * @param {number} groupLength How many characters go in each group.
   * @param {string} indentation The indentation of each line.
   * @returns {?string} The slice laid out, or `null` if the host has no
   *   decoder or the text or the indentation is not all ASCII.
   */
  static #asciiLines(text, start, end, lineLength, groupLength,
      indentation) {
    const decoder = TextSink.#DECODER;

    if (decoder === null) {
      return null;
    }

    const lines  = Math.ceil((end - start) / lineLength);
    const size   = (end - start) + Math.ceil((end - start) / groupLength)
      + (lines * (1 + indentation.length));
    const buffer = (size <= TextSink.#SCRATCH.length)
      ? TextSink.#SCRATCH
      : new Uint8Array(size);

    // Every character code is ORed in, so that one test at the end finds
    // any character outside ASCII.
    let codes = 0;
    let at    = 0;

    for (let line = start; line < end; line += lineLength) {
      const lineEnd = Math.min(line + lineLength, end);

      buffer[at++] = 0x0a; // `\n`

      for (let i = 0; i < indentation.length; i++) {
        const c = indentation.charCodeAt(i);

        codes |= c;
        buffer[at++] = c;
      }

      for (let group = line; group < lineEnd; group += groupLength) {
        const groupEnd = Math.min(group + groupLength, lineEnd);

        if (group !== line) {
          buffer[at++] = 0x20; // A space.
        }

        for (let i = group; i < groupEnd; i++) {
          const c = text.charCodeAt(i);

          codes |= c;
          buffer[at++] = c;
        }
      }
    }

    return (codes < 0x80) ? decoder.decode(buffer.subarray(0, at)) : null;
  }

  /**
   * Lays a slice of text out in lines and groups, as {@link #emitLines}
   * writes it, a piece at a time: what {@link #asciiLines} does in one step,
   * for any text and any host.
   *
   * @param {string} text The text.
   * @param {number} start The index of the slice's first character, the
   *   start of a line.
   * @param {number} end The index just past its last.
   * @param {number} lineLength How many characters go on each line.
   * @param {number} groupLength How many characters go in each group.
   * @param {string} indentation The indentation of each line.
   * @returns {string} The slice laid out.
   */
  static #lines(text, start, end, lineLength, groupLength, indentation) {
    let result = '';

    for (let line = start; line < end; line += lineLength) {
      const lineEnd = Math.min(line + lineLength, end);

      result += `\n${indentation}`;

      for (let group = line; group < lineEnd; group += groupLength) {
        if (group !== line) {
          result += ' ';
        }
        result += text.slice(group, Math.min(group + groupLength, lineEnd));
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
