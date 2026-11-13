import { FabrivalRuntimeError } from '@this/error';
import { StringUtil } from '@this/util';

import { IntfOutputSink } from '#x/IntfOutputSink';
import { SpanKind } from '#x/SpanKind';

/**
 * An output sink that collects plain text: the unstyled path, which ignores
 * each piece's kind and appends its text to a single string. A string holds at
 * most `@this/util`'s `StringUtil.MAX_LENGTH` code units, and we throw a
 * runtime error for text which would be longer, as a value that cannot be
 * written, at the piece that would make it so, before appending that piece.
 *
 * We append each piece to the end of the text, the tail, with `+=`. An
 * engine holds the result of many such appends as a node per piece until
 * the string is read, several times the size of the text itself for text of
 * small pieces. So once the tail has about {@link #CHUNK_LENGTH} code units,
 * we fold it: we flatten it into one string, a chunk, and append that to the
 * chunks before it. A long text is then held at about its own size, a
 * node per chunk; the text of a small value never reaches a fold, and costs
 * what its appends do. The test that finds a full tail is the one that
 * finds a piece that would make the text too long: each piece costs one
 * comparison, and the fold does the rest.
 *
 * @implements {IntfOutputSink}
 */
export class TextSink {
  /**
   * @type {string} The text before {@link #tail}: the chunks folded so far,
   * appended to one another.
   */
  #chunks = '';

  /** @type {string} The text appended since the last fold. */
  #tail = '';

  /**
   * @type {number} The longest the text may be: `StringUtil.MAX_LENGTH` as
   * it was when this instance was made.
   */
  #maxLength = StringUtil.MAX_LENGTH;

  /**
   * @type {number} The longest {@link #tail} may be before it is folded:
   * {@link #CHUNK_LENGTH}, or less where the text is near
   * {@link #maxLength}.
   */
  #room = this.#roomAfter('');

  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {string} The text so far. */
  get text() {
    return this.#chunks + this.#tail;
  }

  /**
   * Appends a piece of text. The text never contains a newline; a line end
   * is written with {@link #newline}.
   *
   * @param {SpanKind} kind_unused The text's kind, which plain text has no
   *   use for.
   * @param {string} text The text.
   * @throws {FabrivalRuntimeError} Thrown if the text would be longer than
   *   `StringUtil.MAX_LENGTH`.
   */
  emit(kind_unused, text) {
    if (text.length <= (this.#room - this.#tail.length)) {
      this.#tail += text;
    } else {
      this.#appendFolding(text);
    }
  }

  /**
   * Appends text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` specifies. We lay the text out a slice of
   * lines at a time, making each slice in one step and appending it as one
   * piece, so that a long payload costs a string node per slice, not one per
   * group.
   *
   * @param {SpanKind} kind_unused The kind of each group, which plain text
   *   has no use for.
   * @param {string} text The text, with nothing between its groups.
   * @param {number} lineLength How many of its characters go on each line,
   *   a multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   * @throws {FabrivalRuntimeError} Thrown if the text would be longer than
   *   `StringUtil.MAX_LENGTH`.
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

      if (slice.length <= (this.#room - this.#tail.length)) {
        this.#tail += slice;
      } else {
        this.#appendFolding(slice);
      }
    }
  }

  /**
   * Ends a line and indents the next.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   * @throws {FabrivalRuntimeError} Thrown if the text would be longer than
   *   `StringUtil.MAX_LENGTH`.
   */
  newline(indentation) {
    if ((1 + indentation.length) > (this.#room - this.#tail.length)) {
      this.#fold(1 + indentation.length);
    }

    this.#tail += '\n';
    this.#tail += indentation;
  }

  /**
   * Appends a piece of text for which the tail has too little room: throws if
   * it would make the text longer than `StringUtil.MAX_LENGTH`, and otherwise
   * folds the tail and appends the piece, to the new tail, or, if it is as long
   * as a chunk by itself, to the chunks, as it is.
   *
   * @param {string} text The piece.
   * @throws {FabrivalRuntimeError} Thrown if the text would be too long.
   */
  #appendFolding(text) {
    this.#fold(text.length);

    if (text.length <= this.#room) {
      this.#tail = text;
    } else {
      this.#chunks += text;
      this.#room    = this.#roomAfter(this.#chunks);
    }
  }

  /**
   * Makes room for more text of the given length, once the tail has too little:
   * throws if it would make the text longer than `StringUtil.MAX_LENGTH`, and
   * otherwise folds the tail into the chunks. The more may be longer than
   * {@link #room} even so (a long indentation, say); then the next append folds
   * it.
   *
   * @param {number} length How long the more is.
   * @throws {FabrivalRuntimeError} Thrown if the text would be too long.
   */
  #fold(length) {
    const tail   = this.#tail;
    const chunks = this.#chunks;

    if (length > (this.#maxLength - chunks.length - tail.length)) {
      throw FabrivalRuntimeError.cannotWriteTooLong(this.#maxLength);
    }

    // We read the tail's first character, which makes the engine flatten
    // the tail: copy it into one string, its pieces then garbage. On V8 14.6
    // (Node 26), in 2026, a text of small pieces held as appended took 10 to
    // 12 bytes per character, and held as flattened chunks, about 1. The
    // read's result decides whether there is anything to fold (an empty
    // tail has no first character), since an optimizing compiler drops a
    // read whose result is unused, and the flattening with it. The plain
    // form, which does not depend on how an engine holds strings, gathers
    // the pieces in an array and joins them, at about three times the time
    // per piece.
    if (!Number.isNaN(tail.charCodeAt(0))) {
      const all = chunks + tail;

      this.#chunks = all;
      this.#tail   = '';
      this.#room   = this.#roomAfter(all);
    }
  }

  /**
   * Finds how long the tail may be after the given chunks.
   *
   * @param {string} chunks The chunks.
   * @returns {number} How long the tail may be.
   */
  #roomAfter(chunks) {
    return Math.min(TextSink.#CHUNK_LENGTH, this.#maxLength - chunks.length);
  }

  //
  // Static members
  //

  /**
   * @type {number} The length, in UTF-16 code units, at which the tail is
   * folded: long enough that a fold's fixed cost is small, short enough that
   * the tail's nodes cost little (at most about 1.5 MB). On V8 14.6 (Node
   * 26), in 2026, a chunk about this long is past the size (128 KiB) from
   * which the engine allocates a string apart from its young generation, so
   * that a collection does not copy it as the text grows. Over compact FVAL1
   * writing of the benchmark's documents, collections took 0.1 s with chunks
   * of this length, 0.34 s with chunks of 16 Ki, and 0.52 s with the text
   * appended and not folded; with 16 Ki, the record-heavy documents wrote up
   * to 40 percent slower. The engine-neutral form is any length that makes a
   * fold rare.
   */
  static #CHUNK_LENGTH = 128 * 1024;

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

    // We OR in every character code, so that one test at the end finds any
    // character outside ASCII.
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
