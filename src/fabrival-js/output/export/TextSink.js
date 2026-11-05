import { IntfOutputSink } from '#x/IntfOutputSink';
import { SpanKind } from '#x/SpanKind';

/**
 * An output sink that collects plain text: the unstyled path, which ignores
 * each piece's kind and appends its text to a single string.
 *
 * @implements {IntfOutputSink}
 */
export class TextSink {
  /** @type {string} The text so far. */
  #text = '';

  // @defaultConstructor

  /** @returns {string} The text so far. */
  get text() {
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
    this.#text += text;
  }

  /**
   * Ends a line and indents the next.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   */
  newline(indentation) {
    this.#text += '\n';
    this.#text += indentation;
  }

  static {
    Object.freeze(this);
  }
}
