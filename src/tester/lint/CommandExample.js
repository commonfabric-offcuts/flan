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
 *
 * An example whose command is just `flan` shows an interactive session, and its
 * output is the session's transcript: each entry, after `> ` on its first line
 * and `| ` on the others, then what the entry wrote. An entry's lines are
 * taken as they are, with no elision.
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
   * @type {?ReadonlyArray<string>} The entries of an interactive session, or
   * `null` if the example is not one.
   */
  #entries;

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

    this.#entries = (text === CommandExample.#SESSION_COMMAND)
      ? Object.freeze(CommandExample.#entriesOf(output))
      : null;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?ReadonlyArray<string>} The entries of an interactive session,
   * in order, or `null` if the example is not one.
   */
  get entries() {
    return this.#entries;
  }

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
   * Finds where a page is wrong about this example, given output which does
   * not match: for an interactive session, at the first entry whose output
   * differs; for any other command, at the command.
   *
   * @param {string} actual The output, stdout and stderr together.
   * @returns {number} The 1-based line of the entry or the command.
   */
  lineOfMismatch(actual) {
    if (this.#entries !== null) {
      const starts = [...this.#output.keys()]
        .filter((i) => this.#output[i].startsWith('> '));

      for (const [n, start] of starts.entries()) {
        const through = this.#patternOf(starts[n + 1] ?? this.#output.length);

        if (!new RegExp(`^${through}(?=> |$)`).test(actual)) {
          return this.#line + 1 + start;
        }
      }
    }

    return this.#line;
  }

  /**
   * Indicates whether the given output is what the example shows: its lines,
   * each followed by a newline, with each `...` matching any text at all.
   *
   * @param {string} actual The output, stdout and stderr together.
   * @returns {boolean} `true` iff it matches.
   */
  matches(actual) {
    const pattern = this.#patternOf(this.#output.length);

    return new RegExp(`^${pattern}$`).test(actual);
  }

  /**
   * Makes the pattern of the first lines of the output, in which `...` is an
   * elision, except in an entry's lines.
   *
   * @param {number} count How many lines.
   * @returns {string} The source of a regular expression.
   */
  #patternOf(count) {
    const escape  = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    const inEntry = (this.#entries === null)
      ? () => false
      : CommandExample.#entryLineTest();

    return this.#output
      .slice(0, count)
      .map((line) => inEntry(line)
        ? `${escape(line)}\n`
        : `${line.split('...').map(escape).join('[\\s\\S]*?')}\n`)
      .join('');
  }

  //
  // Static members
  //

  /** @type {string} The command which starts an interactive session. */
  static #SESSION_COMMAND = 'flan';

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

  /**
   * Reads the entries of an interactive session's transcript.
   *
   * @param {Array<string>} output The transcript's lines.
   * @returns {Array<string>} The entries.
   */
  static #entriesOf(output) {
    const inEntry = CommandExample.#entryLineTest();
    const entries = [];

    for (const line of output) {
      if (!inEntry(line)) {
        continue;
      } else if (line.startsWith('>')) {
        entries.push(line.slice(2));
      } else {
        entries.push(`${entries.pop()}\n${line.slice(2)}`);
      }
    }

    return entries;
  }

  /**
   * Makes a function which, called with each line of a transcript in order,
   * indicates whether the line is one of an entry's: a `> ` line, or a `| `
   * line (or a bare `|`, for an empty line) straight after another of the
   * entry's.
   *
   * @returns {(line: string) => boolean} The function.
   */
  static #entryLineTest() {
    let inEntry = false;

    return (line) => {
      inEntry = line.startsWith('> ')
        || (inEntry && ((line === '|') || line.startsWith('| ')));

      return inEntry;
    };
  }

  static {
    Object.freeze(this);
  }
}
