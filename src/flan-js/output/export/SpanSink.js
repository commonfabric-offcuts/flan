import { IntfOutputSink } from '#x/IntfOutputSink';
import { Span } from '#x/Span';
import { SpanKind } from '#x/SpanKind';

/**
 * An output sink that collects {@link Span}s: the styled path, for a
 * renderer. A line end is a newline span of its own, followed by an
 * indentation span when the next line is indented.
 *
 * @implements {IntfOutputSink}
 */
export class SpanSink {
  /** @type {Array<Span>} The spans so far. */
  #spans = [];

  // @defaultConstructor

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<Span>} The spans so far, frozen. */
  get spans() {
    return Object.freeze([...this.#spans]);
  }

  /**
   * Appends a piece of text, as a span of its own. The text never contains a
   * newline; a line end is written with {@link #newline}.
   *
   * @param {SpanKind} kind The text's kind.
   * @param {string} text The text.
   */
  emit(kind, text) {
    this.#spans.push(new Span(kind, text));
  }

  /**
   * Appends text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` specifies: a span per group and per space
   * between groups, after each line's newline and indentation spans.
   *
   * @param {SpanKind} kind The kind of each group.
   * @param {string} text The text, with nothing between its groups.
   * @param {number} lineLength How many of its characters go on each line,
   *   a multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   */
  emitLines(kind, text, lineLength, groupLength, indentation) {
    for (let line = 0; line < text.length; line += lineLength) {
      const lineEnd = Math.min(line + lineLength, text.length);

      this.newline(indentation);

      for (let group = line; group < lineEnd; group += groupLength) {
        const groupEnd = Math.min(group + groupLength, lineEnd);

        if (group !== line) {
          this.#spans.push(SpanSink.#SPACE);
        }
        this.#spans.push(new Span(kind, text.slice(group, groupEnd)));
      }
    }
  }

  /**
   * Ends a line and indents the next: a newline span, then an indentation
   * span if the indentation is not empty.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   */
  newline(indentation) {
    this.#spans.push(SpanSink.#NEWLINE);

    if (indentation !== '') {
      this.#spans.push(new Span(SpanKind.INDENT, indentation));
    }
  }

  //
  // Static members
  //

  /** @type {Span} A newline, which is always a span of its own. */
  static #NEWLINE = new Span(SpanKind.WHITESPACE, '\n');

  /** @type {Span} The space between two groups of {@link #emitLines}. */
  static #SPACE = new Span(SpanKind.WHITESPACE, ' ');

  static {
    Object.freeze(this);
  }
}
