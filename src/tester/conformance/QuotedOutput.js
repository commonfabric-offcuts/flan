/**
 * Comparison of a `| quote` command's output with its expectation: each is
 * read as one string value in the value syntax, and the two are compared by
 * content, as `conformance/README.md` specifies. Built over the library
 * (whichever copy the caller has), like `ValuesDecoder`, so that this tooling
 * does not import the library itself.
 */

/**
 * Gets the message of a thrown value.
 *
 * @param {*} e The thrown value.
 * @returns {string} Its message.
 */
function messageOf(e) {
  return (e instanceof Error) ? e.message : String(e);
}

/** The comparer. */
export class QuotedOutput {
  //
  // Static members
  //

  /**
   * Makes a comparer over the given library pieces.
   *
   * @param {{ ValueParser: object, Utf8: object }} library The library's
   *   `ValueParser` and `Utf8` classes.
   * @returns {{ contentOf: Function, compare: Function }} `contentOf(bytes)`
   *   reads bytes as one string value and returns its content, throwing an
   *   `Error` if they are not exactly that; `compare(expected, actual)` takes
   *   two such byte arrays and returns `{ equal, expected, actual, problem }`,
   *   where `expected` and `actual` are the contents (`actual` is `null` if
   *   the actual bytes do not read as a string, and `problem` then says why),
   *   and an unreadable expectation throws, since that is a case-file error.
   */
  static forLibrary(library) {
    const { ValueParser, Utf8 } = library;

    const contentOf = (bytes) => {
      const text = Utf8.decode(bytes);
      let   value;

      try {
        value = ValueParser.parseOne(text);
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
   * Splits a one-line string literal into lines of at most `max` columns,
   * using the string syntax's backslash-newline continuation, so that a
   * `| quote` expectation stays readable. A literal that already fits is
   * returned as its one line. Splits never fall inside an escape sequence
   * (`\\e`, `\\"`, `\\u{...}`, and the rest); the preferred split points
   * are, in order, right after the `m` ending an SGR sequence (`\\e[...m`),
   * after a space, and anywhere else. The lines are the expectation's: the
   * first begins with the opening quote, each but the last ends with the
   * continuation backslash, and the last ends with the closing quote.
   *
   * @param {string} literal The literal, quotes included, on one line.
   * @param {number} [max] The maximum line length, in columns (code points),
   *   counting a line's continuation backslash.
   * @returns {Array<string>} The lines.
   */
  static wrap(literal, max = 80) {
    if (!(/^"[^]*"$/.test(literal) && (literal.length >= 2))) {
      throw new Error('Not a string literal.');
    } else if (!Number.isInteger(max) || (max < 4)) {
      throw new Error('`max` must be an integer of at least 4.');
    }

    if (literal.length <= max) {
      return [literal];
    }

    const units = QuotedOutput.#unitsOf(literal.slice(1, -1));
    const lines = [];
    let   text  = '"';
    let   start = 0;

    while (start < units.length) {
      let best = null;
      let j    = start;

      // Grow a candidate line, remembering the best split point that fits
      // along with the continuation backslash.
      while (j < units.length) {
        const { text: unit, sgrEnd } = units[j];

        if ((text.length + unit.length + 1) > max) {
          break;
        }

        text += unit;
        j++;

        let priority = 0;

        if (sgrEnd) {
          priority = 2;
        } else if (unit === ' ') {
          priority = 1;
        }

        if ((best === null) || (priority >= best.priority)) {
          best = { priority, next: j, text };
        }
      }

      if ((j === units.length) && ((text.length + 1) <= max)) {
        lines.push(`${text}"`);
        return lines;
      } else if (best === null) {
        throw new Error('An escape sequence does not fit on a line.');
      }

      lines.push(`${best.text}\\`);
      start = best.next;
      text  = '';
    }

    // Only reachable when the final unit ends exactly at the limit.
    lines.push('"');
    return lines;
  }

  /**
   * Splits a literal's body into indivisible units: an escape sequence, or
   * one code point, each noting whether it is the `m` that ends an SGR
   * sequence.
   *
   * @param {string} body The body, between the quotes.
   * @returns {Array<{ text: string, sgrEnd: boolean }>} The units.
   */
  static #unitsOf(body) {
    const chars  = [...body];
    const result = [];
    let   inSgr  = false;

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];

      if (ch === '\\') {
        let end = i + 2;

        if ((chars[i + 1] === 'u') && (chars[i + 2] === '{')) {
          end = chars.indexOf('}', i) + 1;
        }

        const unit = chars.slice(i, end).join('');

        result.push({ text: unit, sgrEnd: false });
        i = end - 1;

        if ((unit === '\\e') && (chars[end] === '[')) {
          inSgr = true;
        }
      } else if (inSgr && (ch === '[')) {
        result.push({ text: ch, sgrEnd: false });
      } else if (inSgr && /^[A-Za-z]$/.test(ch)) {
        inSgr = false;
        result.push({ text: ch, sgrEnd: ch === 'm' });
      } else {
        if (inSgr && !/^[0-9;]$/.test(ch)) {
          inSgr = false;
        }
        result.push({ text: ch, sgrEnd: false });
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
