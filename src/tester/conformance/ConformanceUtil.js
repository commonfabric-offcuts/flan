/**
 * Parser for the conformance case files under `conformance/`, as described
 * by `conformance/README.md`. Runtime-neutral (no file access): callers hand
 * in `{ path, text }` pairs. Under Node, `FileLoader` reads them from disk;
 * in the browser they come from the generated module
 * `conformance/generated/files.js`.
 *
 * Case shapes, all plain objects:
 *
 * * Round-trip file: `{ path, area, kind: 'round-trip', cases }`, where each
 *   case is `{ line, text }`, `text` being a value in simple indented form.
 * * Access file: `{ path, area, kind: 'access', value, readFormat,
 *   accesses }`, where `value` is `{ line, text }` and each access is
 *   `{ line, expr, expected, expectedFvj1, expectedError }`. `expr` always
 *   starts with `value`. Exactly one of the three expectations is non-null.
 *   For a `==` line whose result side begins with `fvj1:`, `expectedFvj1` is
 *   that text: the FVJ1 encoding of the accessed node, written on its own,
 *   must equal it exactly. For any other `==` line, `expected` is the result
 *   text, a value. For an `error` line, `expectedError` is the exact error
 *   message the line states after ` --> `, or, if it states none, all three
 *   are `null`.
 * * Reject file: `{ path, area, kind: 'reject', cases }`, each case being
 *   `{ line, text, readFormat, expectedError }`: a text which must fail to
 *   parse, and the exact error message (`<line>:<column>: <message>`) given
 *   on a final `--> error: ` line, or `null` if the case gives none.
 * * Conversions file: `{ path, area, kind: 'conversion', cases }`, each case
 *   being `{ line, format, options, source, readFormat, expected }`: reading
 *   `source` and writing it in the named format (`compact`,
 *   `simple-indented`, or `fvj1`), with the `fvi` options listed after the
 *   format on the `-->` line (`options`, usually empty), must produce
 *   exactly `expected`. Where there are options, the expected text in the
 *   file is written with `\e` for an escape character and `\\` for a
 *   backslash, and `expected` is the decoded text.
 *
 * `readFormat` is the format the text is written in: `value-literal` unless
 * the case (or, for an access file, the value paragraph) begins with the
 * line `<-- fvj1`. `line` is the 1-based line number in the file at which
 * the item starts.
 */
export class ConformanceUtil {
  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The read formats a case may name. */
  static READ_FORMATS = Object.freeze(['value-literal', 'fvj1']);

  /**
   * @type {RegExp} Matcher for an `error` access line, with an optional
   * ` --> <message>` suffix. Dot-all, since a line is split off by `\n`
   * alone and may hold other line-terminator characters (such as `U+2028`
   * inside an FVJ1 text).
   */
  static #ERROR_LINE_REGEX = /^error (value.*?)(?: --> (.+))?$/s;

  /** @type {RegExp} Matcher for the expected-error line of a reject case. */
  static #REJECT_ERROR_LINE_REGEX = /^--> error: (.+)$/s;

  /** @type {RegExp} Matcher for an `==` access line. */
  static #EQUALS_LINE_REGEX = /^(value.*?) == (.+)$/s;

  /**
   * @type {RegExp} Matcher for case file paths, with the area and the kind.
   * Any directories before the area (such as the grouping directories under
   * `conformance/`) are allowed and ignored.
   */
  static #PATH_REGEX = /^(?:.*\/)?([a-z][a-zA-Z0-9]*)\/\1-(round-trips|rejects|conversions|[0-9]+)\.txt$/;

  /**
   * @type {RegExp} Matcher for the format line within a conversion case: the
   * format, then any `fvi` options, each introduced by a space and `--`.
   */
  static #FORMAT_LINE_REGEX = /^--> ([a-z0-9-]+)((?: --[a-z][a-z0-9-]*=[^\n]*)?)$/gm;

  /** @type {RegExp} Splitter for the options on a format line. */
  static #OPTION_SPLIT_REGEX = / (?=--[a-z])/;

  /**
   * @type {RegExp} Matcher for the read format line at the start of a case,
   * `<-- <format>`.
   */
  static #HEADER_LINE_REGEX = /^<-- ([a-z0-9-]+)\n/;

  /**
   * Parses all the given files, in order. Files which are not conformance
   * case files (notably, `README.md`) are skipped.
   *
   * @param {Array<{ path: string, text: string }>} files The files.
   * @returns {Array<object>} The parsed files.
   */
  static parseAll(files) {
    const result = [];

    for (const { path, text } of files) {
      if (ConformanceUtil.isCaseFile(path)) {
        result.push(ConformanceUtil.parseFile(path, text));
      }
    }

    return result;
  }

  /**
   * Parses one conformance case file.
   *
   * @param {string} path Path of the file, used to determine the area and kind
   *   of file, and for error messages. Only the final two components matter.
   * @param {string} text Contents of the file.
   * @returns {object} The parsed file.
   */
  static parseFile(path, text) {
    const match = ConformanceUtil.#PATH_REGEX.exec(path);

    if (!match) {
      throw new Error(`Not a conformance case file: ${path}`);
    }

    const [, area, which] = match;
    const paragraphs      = ConformanceUtil.#splitParagraphs(path, text);

    switch (which) {
      case 'round-trips': {
        return { path, area, kind: 'round-trip', cases: paragraphs };
      }

      case 'rejects': {
        return ConformanceUtil.#parseRejects(path, area, paragraphs);
      }

      case 'conversions': {
        return ConformanceUtil.#parseConversions(path, area, paragraphs);
      }

      default: {
        return ConformanceUtil.#parseAccess(path, area, paragraphs);
      }
    }
  }

  /**
   * Indicates whether the given path names a conformance case file.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it names a case file.
   */
  static isCaseFile(path) {
    return ConformanceUtil.#PATH_REGEX.test(path);
  }

  /**
   * Parses an access file, given its paragraphs.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {string} area The area name.
   * @param {Array<{ line: number, text: string }>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseAccess(path, area, paragraphs) {
    if (paragraphs.length !== 2) {
      throw new Error(`${path}: Expected exactly two paragraphs; got ${paragraphs.length}.`);
    }

    const [valueParagraph, rest] = paragraphs;
    const { readFormat, text: valueText, lines: skipped } =
      ConformanceUtil.#splitHeader(path, valueParagraph);
    const value    = { line: valueParagraph.line + skipped, text: valueText };
    const accesses = [];
    let   line     = rest.line;

    for (const text of rest.text.split('\n')) {
      const errorMatch  = ConformanceUtil.#ERROR_LINE_REGEX.exec(text);
      const equalsMatch = ConformanceUtil.#EQUALS_LINE_REGEX.exec(text);

      if (errorMatch) {
        accesses.push({
          line,
          expr:          errorMatch[1],
          expected:      null,
          expectedFvj1:  null,
          expectedError: errorMatch[2] ?? null
        });
      } else if (equalsMatch) {
        const isFvj1 = equalsMatch[2].startsWith('fvj1:');
        accesses.push({
          line,
          expr:          equalsMatch[1],
          expected:      isFvj1 ? null : equalsMatch[2],
          expectedFvj1:  isFvj1 ? equalsMatch[2] : null,
          expectedError: null
        });
      } else {
        throw new Error(`${path}:${line}: Not an access line: ${text}`);
      }

      line++;
    }

    return { path, area, kind: 'access', value, readFormat, accesses };
  }

  /**
   * Parses a conversions file, given its paragraphs.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {string} area The area name.
   * @param {Array<{ line: number, text: string }>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseConversions(path, area, paragraphs) {
    const cases = [];

    for (const paragraph of paragraphs) {
      const { line } = paragraph;
      const { readFormat, text } =
        ConformanceUtil.#splitHeader(path, paragraph);
      const matches = [...text.matchAll(ConformanceUtil.#FORMAT_LINE_REGEX)];

      if (matches.length !== 1) {
        throw new Error(`${path}:${line}: Expected exactly one \`--> <format>\` line in the case.`);
      }

      const [match]  = matches;
      const format   = match[1];
      const options  = (match[2] === '')
        ? []
        : match[2].trim().split(ConformanceUtil.#OPTION_SPLIT_REGEX);
      const source   = text.slice(0, match.index - 1);
      const rawExpected = text.slice(match.index + match[0].length + 1);

      if ((source === '') || (rawExpected === '') || (match.index === 0)
          || ((match.index + match[0].length) === text.length)) {
        throw new Error(`${path}:${line}: Missing value or expected text in the case.`);
      }

      const expected = (options.length === 0)
        ? rawExpected
        : ConformanceUtil.#unescapeExpected(path, line, rawExpected);

      cases.push({ line, format, options, source, readFormat, expected });
    }

    return { path, area, kind: 'conversion', cases };
  }

  /**
   * Parses a rejects file, given its paragraphs.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {string} area The area name.
   * @param {Array<{ line: number, text: string }>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseRejects(path, area, paragraphs) {
    const cases = [];

    for (const paragraph of paragraphs) {
      const { line } = paragraph;
      const { readFormat, text } =
        ConformanceUtil.#splitHeader(path, paragraph);
      const lines = text.split('\n');
      const last  = lines[lines.length - 1];
      const match = ConformanceUtil.#REJECT_ERROR_LINE_REGEX.exec(last);

      if (match) {
        if (lines.length === 1) {
          throw new Error(`${path}:${line}: Expected-error line with no case text before it.`);
        }
        cases.push({
          line, text: lines.slice(0, -1).join('\n'), readFormat,
          expectedError: match[1]
        });
      } else {
        cases.push({ line, text, readFormat, expectedError: null });
      }
    }

    return { path, area, kind: 'reject', cases };
  }

  /**
   * Splits the read format line (`<-- <format>`) off the start of a
   * paragraph, if it has one.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {{ line: number, text: string }} paragraph The paragraph.
   * @returns {{ readFormat: string, text: string, lines: number }} The read
   *   format (`value-literal` if the paragraph names none), the rest of the
   *   paragraph's text, and how many lines were split off.
   */
  static #splitHeader(path, paragraph) {
    const match = ConformanceUtil.#HEADER_LINE_REGEX.exec(paragraph.text);

    if (!match) {
      return { readFormat: 'value-literal', text: paragraph.text, lines: 0 };
    }

    const [, readFormat] = match;

    if (!ConformanceUtil.READ_FORMATS.includes(readFormat)) {
      throw new Error(`${path}:${paragraph.line}: Unknown read format: ${readFormat}`);
    }

    const text = paragraph.text.slice(match[0].length);

    if (ConformanceUtil.#HEADER_LINE_REGEX.test(text)) {
      throw new Error(`${path}:${paragraph.line + 1}: Duplicate read format line.`);
    }

    return { readFormat, text, lines: 1 };
  }

  /**
   * Decodes the expected text of a conversion case with options: `\e` is the
   * escape character and `\\` a backslash; no other backslash sequence is
   * allowed.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {number} line Line of the case, for error messages.
   * @param {string} text The text as written.
   * @returns {string} The decoded text.
   */
  static #unescapeExpected(path, line, text) {
    return text.replace(/\\(.?)/g, (whole, c) => {
      switch (c) {
        case 'e':  return '\x1b';
        case '\\': return '\\';
      }

      throw new Error(`${path}:${line}: Unknown escape in expected text: \`${whole}\``);
    });
  }

  /**
   * Splits text into paragraphs: runs of non-blank lines, separated by one or
   * more blank lines. Leading and trailing blank lines are ignored. Each
   * paragraph's text has no trailing newline. Only a completely empty line is
   * blank; in particular, a line consisting of just `\r` is not, since the
   * cases exercise `\r` as whitespace.
   *
   * @param {string} path Path of the file, for error messages.
   * @param {string} text The text.
   * @returns {Array<{ line: number, text: string }>} The paragraphs, each with
   *   its starting line number.
   */
  static #splitParagraphs(path, text) {
    const lines  = text.split('\n');
    const result = [];
    let   current = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line === '') {
        current = null;
      } else if (current) {
        current.text += `\n${line}`;
      } else {
        current = { line: i + 1, text: line };
        result.push(current);
      }
    }

    if (result.length === 0) {
      throw new Error(`${path}: No cases.`);
    }

    return result;
  }
}
