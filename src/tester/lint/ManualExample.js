/**
 * The command examples in the project's Markdown pages, read as
 * `docs/development/building.md` ("Command examples") specifies them.
 * Runtime-neutral: callers hand in a `MarkdownDoc`.
 *
 * An example block is a fenced block with no info string whose first
 * non-blank line begins with `$ `. Within it, each example is a `$ ` line
 * holding a command, continued over the following lines while a quote
 * (`'...'`, `"..."`, or `$'...'`) is open or the line ends in a backslash,
 * then the lines of its expected output, up to the next `$ ` line, a blank
 * line, or the end of the block. Blank lines separate examples; anything but
 * a `$ ` line after one is malformed. In the output, `...` is an elision:
 * it stands for any text at all, line breaks included.
 *
 * An example block is skipped when the line before it (blank lines aside) is
 * the HTML comment `<!-- examples: skip: <reason> -->`; any other comment
 * starting `examples:`, or that one before a block which is not an example
 * block, is malformed.
 */

/** One example: a command and what it shows. */
export class Example {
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

/** One example block. */
export class ExampleBlock {
  /** @type {string} The path of the page. */
  #path;

  /** @type {number} The 1-based line of the opening fence. */
  #line;

  /** @type {ReadonlyArray<Example>} The examples, in order. */
  #examples;

  /** @type {?string} Why the block is skipped, or `null` if it is run. */
  #skipReason;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path of the page.
   * @param {number} line The line of the opening fence.
   * @param {Array<Example>} examples The examples.
   * @param {?string} skipReason Why the block is skipped, or `null`.
   */
  constructor(path, line, examples, skipReason) {
    this.#path       = path;
    this.#line       = line;
    this.#examples   = Object.freeze([...examples]);
    this.#skipReason = skipReason;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<Example>} The examples, in order. */
  get examples() {
    return this.#examples;
  }

  /** @returns {number} The line of the opening fence. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The path of the page. */
  get path() {
    return this.#path;
  }

  /** @returns {?string} Why the block is skipped, or `null` if it is run. */
  get skipReason() {
    return this.#skipReason;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a comment addressed to this check. */
  static #MARKER_REGEX = /^examples:/;

  /** @type {RegExp} Matcher for the skip marker. */
  static #SKIP_REGEX = /^examples: skip: (\S.*)$/;

  /**
   * Finds the example blocks of a page.
   *
   * @param {object} doc The page, a `MarkdownDoc`.
   * @returns {Array<ExampleBlock>} The blocks, in order.
   * @throws {Error} Thrown if a block or a marker is malformed, with the path
   *   and line.
   */
  static allIn(doc) {
    const result = [];

    for (const block of doc.blocks) {
      const comment   = block.comment ?? '';
      const isMarker  = ExampleBlock.#MARKER_REGEX.test(comment);
      const skipMatch = ExampleBlock.#SKIP_REGEX.exec(comment);
      const first     = block.lines.find((line) => line.trim() !== '');
      const isExample = (block.info === '') && (first?.startsWith('$ ') ?? false);

      if (isMarker && !(skipMatch && isExample)) {
        throw new Error(`${doc.path}:${block.line}: Expected \`<!-- examples: skip: <reason> -->\` before an example block, found \`<!-- ${comment} -->\`.`);
      }

      if (isExample) {
        result.push(new ExampleBlock(
          doc.path, block.line, ExampleBlock.#examplesOf(doc.path, block),
          skipMatch?.[1] ?? null));
      }
    }

    return result;
  }

  /**
   * Reads the examples of one example block.
   *
   * @param {string} path The path, for errors.
   * @param {object} block The `FencedBlock`.
   * @returns {Array<Example>} The examples.
   */
  static #examplesOf(path, block) {
    const lines    = block.lines;
    const examples = [];
    let   at       = 0;

    // The 1-based line of the block's content line at the given index.
    const lineOf = (i) => block.line + 1 + i;

    while (at < lines.length) {
      if (lines[at].trim() === '') {
        at++;
        continue;
      }

      if (!lines[at].startsWith('$ ')) {
        throw new Error(`${path}:${lineOf(at)}: Expected \`$ \` to start an example after a blank line.`);
      }

      const commandAt = at;
      let   text      = lines[at].slice(2);

      for (at++; Example.continues(text); at++) {
        if (at >= lines.length) {
          throw new Error(`${path}:${lineOf(commandAt)}: The command continues past the end of the block.`);
        }
        text += `\n${lines[at]}`;
      }

      const output = [];

      for (; at < lines.length; at++) {
        const line = lines[at];

        if ((line.trim() === '') || line.startsWith('$ ')) {
          break;
        }

        output.push(line);
      }

      examples.push(new Example(lineOf(commandAt), text, output));
    }

    return examples;
  }

  static {
    Object.freeze(this);
  }
}
