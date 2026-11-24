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
   * spaces and then a `-` if there is one.
   */
  static #LEADING_QUOTES_REGEX = /^ *-?("+)/;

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
   * quotes unindented (after a `-` if the string does not end with a
   * newline), a line of the string per line, in which a line too long to
   * fit is split with a backslash at the end of each piece but the last.
   * A run of code points which take a `\\u{...}` escape is written as one
   * escape, as FVAL1's indented layout writes it (`\\u{1, 1f}`). Splits never
   * fall inside an escape sequence (`\\e`, `\\u{...}`, and the rest), except
   * that a run's escape which does not fit is ended between two code points
   * and continued as an escape of its own on the next line; the preferred
   * split points are, in order, right after the `m` ending an SGR sequence
   * (`\\e[...m`), after a space, and anywhere else. A line which would read
   * as a case file's block terminator has its first `-` written as an
   * escape.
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
      for (const piece of QuotedOutput.#piecesOf(logical[i], max)) {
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

    return [quotes, ...lines, endsLine ? quotes : `-${quotes}`];
  }

  /**
   * Splits one line of a string into the pieces that
   * {@link QuotedOutput.expectationLines} writes it as, each a line of the
   * expectation.
   *
   * @param {string} line The line, with no newline in it.
   * @param {number} max The maximum length of a piece, counting its
   *   backslash.
   * @returns {Array<string>} The pieces.
   */
  static #piecesOf(line, max) {
    const units  = QuotedOutput.#unitsOf(line);
    const pieces = [];
    let   start  = 0;
    let   left   = 0;

    for (const { text } of units) {
      left += text.length;
    }

    for (;;) {
      // Everything left is the last piece, if it fits.
      if (left <= max) {
        pieces.push(units.slice(start).map(({ text }) => text).join(''));
        return pieces;
      }

      // Grow a candidate piece, remembering the best split point that fits
      // along with the backslash. A run of code points written as one
      // `\u{...}` escape which does not fit whole may be split: its first
      // code points end this piece, as an escape of their own, and the rest
      // begins the next.
      let best = null;
      let text = '';

      for (let j = start; j < units.length; j++) {
        const { text: unit, sgrEnd, hexes } = units[j];

        if ((text.length + unit.length + 1) > max) {
          const room = max - 1 - text.length;
          const head = (hexes.length > 1)
            ? QuotedOutput.#runHeadFitting(hexes, room)
            : 0;

          if ((head !== 0) && ((best === null) || (best.priority === 0))) {
            best = {
              priority: 0,
              next:     j,
              text:     text + QuotedOutput.#runText(hexes.slice(0, head)),
              rest:     QuotedOutput.#runUnit(hexes.slice(head))
            };
          }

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
      start = best.next;

      if (best.rest) {
        units[start] = best.rest;
      }

      left = 0;

      for (let j = start; j < units.length; j++) {
        left += units[j].text.length;
      }
    }
  }

  /**
   * Gets the number of code points at the head of a run whose escape fits in
   * the given room.
   *
   * @param {Array<string>} hexes The run's code points, in hex.
   * @param {number} room The room, in columns.
   * @returns {number} The number, `0` if not even one fits.
   */
  static #runHeadFitting(hexes, room) {
    let count = 0;

    while ((count < hexes.length)
        && (QuotedOutput.#runText(hexes.slice(0, count + 1)).length <= room)) {
      count++;
    }

    return count;
  }

  /**
   * Gets the escape for a run of code points, as the indented layout of FVAL1
   * writes it: `\u{...}` with the code points separated by a comma and a
   * space.
   *
   * @param {Array<string>} hexes The code points, in hex.
   * @returns {string} The escape.
   */
  static #runText(hexes) {
    return `\\u{${hexes.join(', ')}}`;
  }

  /**
   * Makes the unit of a run of code points written as one escape.
   *
   * @param {Array<string>} hexes The code points, in hex.
   * @returns {{ text: string, sgrEnd: boolean, hexes: Array<string> }} The
   *   unit.
   */
  static #runUnit(hexes) {
    return { text: QuotedOutput.#runText(hexes), sgrEnd: false, hexes };
  }

  /**
   * Splits a line of a string into the units of its text as a multi-line
   * string writes it: a code point as itself, the escape with a form of its
   * own for one that has one (a backslash, a carriage return, a tab, an
   * escape character), or, for a run of code points which need a `\u{...}`
   * escape (other control characters, unpaired surrogates), one escape for
   * the whole run. Each unit notes whether it is the `m` that ends an SGR
   * sequence, and a run's unit lists its code points in hex. A quote is
   * itself. A unit is not split, except that {@link #piecesOf} may split a
   * run's escape into two.
   *
   * @param {string} line The line, with no newline in it.
   * @returns {Array<{ text: string, sgrEnd: boolean, hexes: Array<string> }>}
   *   The units, `hexes` being empty for all but a run's.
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
        const hex  = code.toString(16);
        const last = result[result.length - 1];

        // Not part of an SGR sequence, which this ends if one is open.
        inSgr  = false;
        wasEsc = false;

        if (last && (last.hexes.length !== 0)) {
          result[result.length - 1] =
            QuotedOutput.#runUnit([...last.hexes, hex]);
        } else {
          result.push(QuotedOutput.#runUnit([hex]));
        }

        continue;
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
      result.push({ text, sgrEnd: isEnd, hexes: [] });
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
