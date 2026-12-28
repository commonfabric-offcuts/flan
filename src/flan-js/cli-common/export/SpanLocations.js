import { FlanRuntimeError, SpanText } from '@this/error';

/**
 * The locations a command-line tool gives for a span of a program's text, as
 * the manual's errors page states them: lines and columns from `1`, counted in
 * code points, a line break being `\n`, `\r`, or `\r\n`.
 */
export class SpanLocations {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets the location of a span in a program: `<path>:<line>:<column>` for
   * a span of one character, or with no length, or length `0`;
   * `<path>:<line>:<column>-<endColumn>` for one within a line; and
   * `<path>:<line>:<column>-<endLine>:<endColumn>` for one which crosses
   * lines, the end being the span's last character; and `<path>` alone for a
   * span with no start. With no text (a program given as its AST, whose
   * source the host does not have), or for a span which is not in the program,
   * as one with no path is not, it is the span's own
   * `<path>@<start>+<length>`, as a runtime error's message gives it:
   * `<path>@<start>` with no length or length `0`, `<path>` alone with no
   * start, and with no path, what begins with the `@`.
   *
   * @param {?string} text The program's text, or `null` if the host does
   *   not have it.
   * @param {?string} path The program's path, as its spans name it, or `null`
   *   if `text` is.
   * @param {{ path?: string, start?: number, length?: number }} span The
   *   span.
   * @returns {?string} The location, or `null` if the span has neither a start
   *   nor a path.
   */
  static locationOf(text, path, span) {
    return SpanText.locationOf(text, path, span);
  }


  /**
   * Gets the message line for an error a program raised as it ran: a runtime
   * error which carries a span is located by it
   * (`<location>: <message>`, the message without a location of its own);
   * any other error, one whose location would be empty included, is given by
   * its message.
   *
   * @param {Error} error The error.
   * @param {?string} text The program's text, or `null` if the host does
   *   not have it (see {@link #locationOf}).
   * @param {?string} path The program's path, as its spans name it, or `null`
   *   if `text` is.
   * @returns {string} The message line.
   */
  static messageOf(error, text, path) {
    if ((error instanceof FlanRuntimeError) && (error.span !== null)) {
      const location = SpanLocations.locationOf(text, path, error.span);

      if ((location !== null) && (location !== '')) {
        return `${location}: ${error.catalogMessage}`;
      }
    }

    return error.message;
  }

  /**
   * Gets the line and column of a character of a text, given by its index
   * in code points, counted as a syntax error's location is: lines and
   * columns from `1`, a line break being `\n`, `\r`, or `\r\n`.
   *
   * @param {string} text The text.
   * @param {number} index The character's index, in code points.
   * @returns {{ line: number, column: number }} The line and column.
   */
  static positionOf(text, index) {
    return SpanText.positionOf(text, index);
  }


  static {
    Object.freeze(this);
  }
}
