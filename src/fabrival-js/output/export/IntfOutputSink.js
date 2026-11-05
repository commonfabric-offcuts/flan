import { FabrivalInternalError } from '@this/error';

import { SpanKind } from '#x/SpanKind';

/**
 * Where a writer's layout code puts its output: text, piece by piece, each
 * piece with its kind. A writer lays a value out once, through this
 * interface, and the implementation decides what that produces: plain text
 * (`TextSink`, which ignores the kinds) or spans (`SpanSink`,
 * which a renderer styles by). So the plain path does no style-related work
 * beyond passing a constant it ignores, and the two paths cannot disagree
 * about layout. A writer picks the implementation once, at the start of an
 * operation.
 *
 * @interface
 */
export class IntfOutputSink {
  /**
   * Appends a piece of text. The text never contains a newline; a line end
   * is written with {@link #newline}.
   *
   * @param {SpanKind} kind_unused The text's kind.
   * @param {string} text_unused The text.
   */
  emit(kind_unused, text_unused) {
    throw FabrivalInternalError.abstractMethod('emit');
  }

  /**
   * Ends a line and indents the next.
   *
   * @param {string} indentation_unused The next line's indentation, which
   *   may be empty.
   */
  newline(indentation_unused) {
    throw FabrivalInternalError.abstractMethod('newline');
  }

  static {
    Object.freeze(this);
  }
}
