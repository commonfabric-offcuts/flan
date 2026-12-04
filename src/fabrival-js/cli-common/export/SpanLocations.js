import { FabrivalRuntimeError } from '@this/fabrival';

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
   * source the host does not have), it is the span's own
   * `<path>@<start>+<length>`, as a runtime error's message gives it:
   * `<path>@<start>` with no length or length `0`, and `<path>` alone with
   * no start, the path being the span's or else the given one.
   *
   * @param {?string} text The program's text, or `null` if the host does
   *   not have it.
   * @param {string} path The program's path, as its spans name it.
   * @param {{ path?: string, start?: number, length?: number }} span The
   *   span. One with no path is taken to be in the program.
   * @returns {?string} The location, or `null` if the span is not in the
   *   program.
   */
  static locationOf(text, path, span) {
    const startIndex = span.start ?? null;
    const length     = span.length ?? 0;

    if (text === null) {
      const where = span.path ?? path;

      return (startIndex === null)
        ? where
        : `${where}@${startIndex}${(length > 0) ? `+${length}` : ''}`;
    } else if ((span.path ?? path) !== path) {
      return null;
    } else if (startIndex === null) {
      return path;
    }

    const start = SpanLocations.positionOf(text, startIndex);
    const where = `${path}:${start.line}:${start.column}`;

    if (length <= 1) {
      return where;
    }

    const end = SpanLocations.positionOf(text, startIndex + length - 1);

    return (end.line === start.line)
      ? `${where}-${end.column}`
      : `${where}-${end.line}:${end.column}`;
  }

  /**
   * Gets the message line for an error a program raised as it ran: a runtime
   * error which carries a span in the program is located by it
   * (`<location>: <message>`, the message without a location of its own);
   * any other error is given by its message.
   *
   * @param {Error} error The error.
   * @param {?string} text The program's text, or `null` if the host does
   *   not have it (see {@link #locationOf}).
   * @param {string} path The program's path, as its spans name it.
   * @returns {string} The message line.
   */
  static messageOf(error, text, path) {
    if ((error instanceof FabrivalRuntimeError) && (error.span !== null)) {
      const location = SpanLocations.locationOf(text, path, error.span);

      if (location !== null) {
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
    let line   = 1;
    let column = 1;
    let count  = 0;
    let prev   = '';

    for (const char of text) {
      if (count === index) {
        break;
      }

      if ((char === '\n') && (prev === '\r')) {
        // The second of a `\r\n`, which with the first is one line break.
      } else if ((char === '\n') || (char === '\r')) {
        line++;
        column = 1;
      } else {
        column++;
      }

      prev = char;
      count++;
    }

    return { line, column };
  }

  static {
    Object.freeze(this);
  }
}
