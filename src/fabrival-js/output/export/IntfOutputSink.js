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
   * Appends text laid out in lines and groups, as a long `bytes` or `hash`
   * payload is: for each `lineLength` characters of the text (the last line
   * perhaps fewer), a line end and `indentation` (as {@link #newline}
   * writes them), and then the line's characters in groups of `groupLength`
   * (the last perhaps fewer), each a piece of the given kind, with a
   * piece of whitespace, a single space, between each two. So it writes
   * exactly what those calls of {@link #newline} and {@link #emit} would,
   * and an implementation may lay the text out in bulk instead of piece by
   * piece. The text never contains a newline.
   *
   * @param {SpanKind} kind_unused The kind of each group.
   * @param {string} text_unused The text, with nothing between its groups.
   * @param {number} lineLength_unused How many of its characters go on each
   *   line, a multiple of `groupLength`.
   * @param {number} groupLength_unused How many of its characters go in
   *   each group, a positive integer.
   * @param {string} indentation_unused The indentation of each line, which
   *   may be empty.
   */
  emitLines(kind_unused, text_unused, lineLength_unused, groupLength_unused,
      indentation_unused) {
    throw FabrivalInternalError.abstractMethod('emitLines');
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
