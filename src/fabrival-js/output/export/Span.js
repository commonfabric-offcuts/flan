import { FabrivalArgumentError } from '@this/error';

import { SpanKind } from '#x/SpanKind';

/**
 * One piece of output text with its kind. A stringifier emits a sequence of
 * these for a value, and a renderer turns the sequence into text, styled or
 * not. A newline appears only as the whole text of a span of kind
 * {@link SpanKind.WHITESPACE}, so that a renderer can treat line ends apart
 * from everything else.
 */
export class Span {
  /** @type {SpanKind} The kind. */
  #kind;

  /** @type {string} The text. */
  #text;

  /**
   * Constructs an instance.
   *
   * @param {SpanKind} kind The kind.
   * @param {string} text The text.
   */
  constructor(kind, text) {
    if (!(kind instanceof SpanKind)) {
      throw FabrivalArgumentError.mustBe('kind', 'SpanKind');
    } else if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (text.includes('\n')) {
      if (kind !== SpanKind.WHITESPACE) {
        throw FabrivalArgumentError.newlineInSpan(kind.name);
      } else if (text !== '\n') {
        throw FabrivalArgumentError.newlineNotAlone();
      }
    }

    this.#kind = kind;
    this.#text = text;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {SpanKind} The kind. */
  get kind() {
    return this.#kind;
  }

  /** @returns {string} The text. */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /**
   * Joins the text of spans, with no styling: the plain rendering.
   *
   * @param {Iterable<Span>} spans The spans.
   * @returns {string} The text.
   */
  static textOf(spans) {
    const parts = [];

    for (const span of spans) {
      parts.push(span.text);
    }

    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
