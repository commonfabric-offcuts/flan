/**
 * One command example in a Markdown page, as `docs/development/building.md`
 * ("Command examples") specifies them: a command and the output it shows.
 * Runtime-neutral.
 *
 * An example is a `$ ` line holding a command, continued over the following
 * lines while a quote (`'...'`, `"..."`, or `$'...'`) is open or the line ends
 * in a backslash, then the lines of its expected output, up to the next `$ `
 * line, a blank line, or the end of the block. In the output, `...` is an
 * elision: it stands for any text at all, line breaks included.
 */
export class CommandExample {
  /** @type {number} The 1-based line of the `$ ` line. */
  #line;

  /**
   * @type {string} The command, after `$ `, with any continuation lines
   * joined by newlines, for the shell to read as written.
   */
  #text;

  /**
   * @type {ReadonlyArray<string>} The lines of expected output, which is
   * stdout and stderr together, as a terminal shows them.
   */
  #output;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line of the `$ ` line.
   * @param {string} text The command.
   * @param {Array<string>} output The lines of expected output.
   */
  constructor(line, text, output) {
    this.#line   = line;
    this.#text   = text;
    this.#output = Object.freeze([...output]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The line of the `$ ` line. */
  get line() {
    return this.#line;
  }

  /** @returns {ReadonlyArray<string>} The lines of expected output. */
  get output() {
    return this.#output;
  }

  /** @returns {string} The command. */
  get text() {
    return this.#text;
  }

  /**
   * Indicates whether the given output is what the example shows: its lines,
   * each followed by a newline, with each `...` matching any text at all.
   *
   * @param {string} actual The output, stdout and stderr together.
   * @returns {boolean} `true` iff it matches.
   */
  matches(actual) {
    const expected = this.#output.map((line) => `${line}\n`).join('');
    const pattern  = expected
      .split('...')
      .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
      .join('[\\s\\S]*?');

    return new RegExp(`^${pattern}$`).test(actual);
  }

  //
  // Static members
  //

  /**
   * Indicates whether a command continues on the next line: a quote is
   * open, or the text ends in a backslash outside single quotes.
   *
   * @param {string} text The command so far.
   * @returns {boolean} `true` iff it continues.
   */
  static continues(text) {
    // The character which closes the open quote, or `null` outside quotes;
    // and whether the quote is a single-quoted one, inside which a
    // backslash is literal.
    let close   = null;
    let literal = false;

    for (let at = 0; at < text.length; at++) {
      const c = text[at];

      if (literal) {
        if (c === '\'') {
          close   = null;
          literal = false;
        }
      } else if (c === '\\') {
        if (at + 1 >= text.length) {
          return true;
        }
        at++;
      } else if (close !== null) {
        if (c === close) {
          close = null;
        }
      } else if (c === '\'') {
        close   = '\'';
        literal = true;
      } else if (c === '"') {
        close = '"';
      } else if ((c === '$') && (text[at + 1] === '\'')) {
        // An ANSI-C quote, `$'...'`, takes backslash escapes, so it ends at
        // an unescaped `'` the way a double-quoted string ends at `"`.
        close = '\'';
        at++;
      }
    }

    return close !== null;
  }

  static {
    Object.freeze(this);
  }
}
