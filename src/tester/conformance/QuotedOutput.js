/**
 * Gets the message of a thrown value.
 *
 * @param {*} e The thrown value.
 * @returns {string} Its message.
 */
function messageOf(e) {
  return (e instanceof Error) ? e.message : String(e);
}

/**
 * Comparer of a `| quote` command's output with its expectation: each is
 * read as one string value in FVAL, and the two are compared by content, as
 * `conformance/README.md` specifies. Built over the library (whichever copy
 * the caller has), like `ValuesDecoder`, so that this tooling does not import
 * the library itself.
 */
export class QuotedOutput {
  //
  // Static members
  //

  /**
   * @type {Map<string, string>} The escapes with forms of their own, by the
   * character they stand for, other than the quote's.
   */
  static #ESCAPES = new Map([
    ['\\', '\\\\'], ['\r', '\\r'], ['\t', '\\t'], ['\x1b', '\\e']
  ]);

  /**
   * @type {RegExp} Matcher for the quotes that a line begins with, after any
   * spaces.
   */
  static #LEADING_QUOTES_REGEX = /^ *("+)/;

  /** @type {RegExp} Matcher for a block terminator, as the parser's. */
  static #TERMINATOR_REGEX = /^--(?: (no-newline)| < (\S+))?$/;

  /**
   * Makes a comparer over the given library pieces.
   *
   * @param {{ Fval1Parser: object, Utf8: object }} library The library's
   *   `Fval1Parser` and `Utf8` classes.
   * @returns {{ contentOf: Function, compare: Function }} `contentOf(bytes)`
   *   reads bytes as one string value and returns its content, throwing an
   *   `Error` if they are not exactly that; `compare(expected, actual)` takes
   *   two such byte arrays and returns `{ equal, expected, actual, problem }`,
   *   where `expected` and `actual` are the contents (`actual` is `null` if
   *   the actual bytes do not read as a string, and `problem` then gives the
   *   reason),
   *   and an unreadable expectation throws, since that is a case-file error.
   */
  static forLibrary(library) {
    const { Fval1Parser, Utf8 } = library;

    const contentOf = (bytes) => {
      const text = Utf8.decode(bytes);
      let   value;

      try {
        value = Fval1Parser.parseOne(text);
      } catch (e) {
        throw new Error(`Not a single value: ${messageOf(e)}`);
      }

      if (value.typeName !== 'string') {
        throw new Error(`Not a string value; got a ${value.typeName}.`);
      }

      return value.value;
    };

    const compare = (expectedBytes, actualBytes) => {
      const expected = contentOf(expectedBytes);
      let   actual   = null;
      let   problem  = null;

      try {
        actual = contentOf(actualBytes);
      } catch (e) {
        problem =
          `stdout does not read as one string value: ${messageOf(e)}`;
      }

      if ((problem === null) && (actual !== expected)) {
        problem = 'stdout differs as a string value';
      }

      return { equal: problem === null, expected, actual, problem };
    };

    return { contentOf, compare };
  }

  /**
   * Renders a string as the lines of a `| quote` expectation, as
   * `conformance/README.md` ("Updating expectations") describes: a
   * single-line string if the string has no newline and the literal fits in
   * `max` columns, and otherwise a multi-line string with its closing run of
   * quotes unindented, a line of the string per line, in which a line too
   * long to fit is split with a backslash at the end of each piece but the
   * last. Splits never fall inside an escape sequence (`\\e`, `\\u{...}`,
   * and the rest); the preferred split points are, in order, right after
   * the `m` ending an SGR sequence (`\\e[...m`), after a space, and anywhere
   * else. A line which would read as a case file's block terminator has its
   * first `-` written as an escape.
   *
   * @param {string} content The string.
   * @param {number} [max] The maximum line length, in columns (UTF-16 code
   *   units), counting a piece's backslash.
   * @returns {Array<string>} The lines.
   */
  static expectationLines(content, max = 80) {
    if (!Number.isInteger(max) || (max < 12)) {
      throw new Error('`max` must be an integer of at least 12.');
    }

    if (!content.includes('\n')) {
      const escaped = QuotedOutput.#unitsOf(content)
        .map(({ text }) => ((text === '"') ? '\\"' : text))
        .join('');

      if ((escaped.length + 2) <= max) {
        return [`"${escaped}"`];
      }
    }

    const logical  = content.split('\n');
    const endsLine = (logical[logical.length - 1] === '');
    const lines    = [];
    let   count    = 3;

    if (endsLine) {
      logical.pop();
    }

    for (let i = 0; i < logical.length; i++) {
      const isCut = !endsLine && (i === (logical.length - 1));

      for (const piece of QuotedOutput.#piecesOf(logical[i], isCut, max)) {
        const leading = QuotedOutput.#LEADING_QUOTES_REGEX.exec(piece);

        if ((leading !== null) && (leading[1].length >= count)) {
          count = leading[1].length + 1;
        }

        lines.push(QuotedOutput.#TERMINATOR_REGEX.test(piece)
          ? `\\u{2d}${piece.slice(1)}`
          : piece);
      }
    }

    const quotes = '"'.repeat(count);

    return [quotes, ...lines, quotes];
  }

  /**
   * Splits one line of a string into the pieces that
   * {@link QuotedOutput.expectationLines} writes it as, each a line of the
   * expectation.
   *
   * @param {string} line The line, with no newline in it.
   * @param {boolean} isCut Whether the string ends with this line and no
   *   newline, so that a backslash ends its last piece too.
   * @param {number} max The maximum length of a piece, counting its
   *   backslash.
   * @returns {Array<string>} The pieces.
   */
  static #piecesOf(line, isCut, max) {
    const units  = QuotedOutput.#unitsOf(line);
    const pieces = [];
    let   start  = 0;
    let   left   = 0;

    for (const { text } of units) {
      left += text.length;
    }

    for (;;) {
      // Everything left is the last piece, if it fits.
      if ((left + (isCut ? 1 : 0)) <= max) {
        const rest = units.slice(start).map(({ text }) => text).join('');

        pieces.push(isCut ? `${rest}\\` : rest);
        return pieces;
      }

      // Grow a candidate piece, remembering the best split point that fits
      // along with the backslash.
      let best = null;
      let text = '';

      for (let j = start; j < units.length; j++) {
        const { text: unit, sgrEnd } = units[j];

        if ((text.length + unit.length + 1) > max) {
          break;
        }

        text += unit;

        let priority = 0;

        if (sgrEnd) {
          priority = 2;
        } else if (unit === ' ') {
          priority = 1;
        }

        if ((best === null) || (priority >= best.priority)) {
          best = { priority, next: j + 1, text };
        }
      }

      if (best === null) {
        throw new Error('An escape sequence does not fit on a line.');
      }

      pieces.push(`${best.text}\\`);
      left  -= best.text.length;
      start  = best.next;
    }
  }

  /**
   * Splits a line of a string into indivisible units of its text as a
   * multi-line string writes it: a code point as itself, or the escape for
   * one that needs it (a backslash, a control character, an unpaired
   * surrogate), each noting whether it is the `m` that ends an SGR sequence.
   * A quote is itself.
   *
   * @param {string} line The line, with no newline in it.
   * @returns {Array<{ text: string, sgrEnd: boolean }>} The units.
   */
  static #unitsOf(line) {
    const result = [];
    let   inSgr  = false;
    let   wasEsc = false;

    for (const ch of line) {
      const code  = /** @type {number} */ (ch.codePointAt(0));
      const isEsc = (code === 0x1b);
      let   text  = ch;
      let   isEnd = false;

      if (QuotedOutput.#ESCAPES.has(ch)) {
        text = /** @type {string} */ (QuotedOutput.#ESCAPES.get(ch));
      } else if ((code < 0x20) || (code === 0x7f)
          || ((code >= 0xd800) && (code <= 0xdfff))) {
        text = `\\u{${code.toString(16)}}`;
      }

      if (wasEsc && (ch === '[')) {
        inSgr = true;
      } else if (inSgr && /^[A-Za-z]$/.test(ch)) {
        inSgr = false;
        isEnd = (ch === 'm');
      } else if (inSgr && !/^[0-9;]$/.test(ch)) {
        inSgr = false;
      }

      wasEsc = isEsc;
      result.push({ text, sgrEnd: isEnd });
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
