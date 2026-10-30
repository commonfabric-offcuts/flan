/**
 * Writer of case files in the format `conformance/README.md` specifies, for
 * the tools that generate them (the fixture converters and the migration
 * tool): file sections, commands with their expectations, and comments,
 * rendered as text. Runtime-neutral.
 */

/** The writer. */
export class CaseWriter {
  /** @type {Array<string>} The output lines. */
  #lines = [];

  /** @type {Set<string>} The file section names written so far. */
  #names = new Set();

  /** @returns {string} The file text. */
  get text() {
    return `${this.#lines.join('\n')}\n`;
  }

  /**
   * Adds a comment block: the text as `#` lines, bracketed by a bare `#`
   * line before and after, like the section-marker comments in the JS
   * code. The text is wrapped at spaces so that each line stays within
   * {@link CaseWriter.LINE_WIDTH}; a newline in the text forces a line
   * break.
   *
   * @param {string} text The comment text.
   */
  comment(text) {
    this.#blank();

    const width = CaseWriter.LINE_WIDTH - '# '.length;

    this.#lines.push('#');
    for (const paragraph of text.split('\n')) {
      for (const line of CaseWriter.wrapText(paragraph, width)) {
        this.#lines.push(`# ${line}`);
      }
    }
    this.#lines.push('#');
  }

  /**
   * Adds a file section.
   *
   * @param {string} name The name.
   * @param {string} content The content, exactly.
   */
  file(name, content) {
    if (this.#names.has(name)) {
      throw new Error(`Duplicate file section: ${name}`);
    }

    this.#blank();
    this.#lines.push(`${name}:`);
    this.#block(content, name);
    this.#names.add(name);
  }

  /**
   * Adds a command with its expectations.
   *
   * @param {string} text The command line, after `$ `.
   * @param {object} expect What to expect: `stdout` (text) or `stdoutFile`
   *   (the name of a section written earlier), and optionally `stderr`
   *   (text; absent or empty for none) and `status` (default 0).
   */
  command(text, expect) {
    const status = expect.status ?? 0;
    const stderr = expect.stderr ?? '';

    this.#blank();
    this.#lines.push(...CaseWriter.wrapCommand(text));

    if (expect.stdoutFile !== undefined) {
      if (!this.#names.has(expect.stdoutFile)) {
        throw new Error(`No file section named ${expect.stdoutFile}`);
      }
      this.#lines.push(`-- < ${expect.stdoutFile}`);
    } else {
      this.#block(expect.stdout ?? '', 'stdout');
    }

    if (stderr !== '') {
      this.#lines.push('stderr:');
      this.#block(stderr, 'stderr');
    }
    if (status !== 0) {
      this.#lines.push(`exit ${status}`);
    }
  }

  /** Adds a blank line, unless at the start or after one. */
  #blank() {
    if ((this.#lines.length !== 0)
        && (this.#lines[this.#lines.length - 1] !== '')) {
      this.#lines.push('');
    }
  }

  /**
   * Adds the lines of a content block with its terminator.
   *
   * @param {string} content The content, exactly; empty for an empty block.
   * @param {string} what What the block is, for errors.
   */
  #block(content, what) {
    if (content === '') {
      this.#lines.push('--');
      return;
    }

    const noNewline = !content.endsWith('\n');
    const body      = noNewline ? content : content.slice(0, -1);

    for (const line of body.split('\n')) {
      if (CaseWriter.#TERMINATOR_REGEX.test(line)) {
        throw new Error(`The content of ${what} has a line that reads as a terminator: ${line}`);
      }
    }

    this.#lines.push(body, noNewline ? '-- no-newline' : '--');
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a block terminator. */
  static #TERMINATOR_REGEX = /^--(?: (no-newline)| < (\S+))?$/;

  /**
   * Wraps text at spaces so that no line exceeds a width (a word longer than
   * the width stands alone on its line).
   *
   * @param {string} text The text.
   * @param {number} width The maximum line width, in columns.
   * @returns {Array<string>} The lines.
   */
  static wrapText(text, width) {
    const lines = [];
    let   line  = '';

    for (const word of text.split(' ')) {
      if (line === '') {
        line = word;
      } else if ((line.length + 1 + word.length) <= width) {
        line = `${line} ${word}`;
      } else {
        lines.push(line);
        line = word;
      }
    }

    lines.push(line);
    return lines;
  }

  /** @type {number} The width case files keep their command lines within. */
  static LINE_WIDTH = 80;

  /**
   * Quotes a word for a command line, in the forms the in-process
   * recognizer reads: bare when it is plain, else single-quoted, else
   * double-quoted with escapes.
   *
   * @param {string} word The word.
   * @returns {string} The word, quoted if need be.
   */
  static shellWord(word) {
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) {
      return word;
    } else if (!word.includes('\'')) {
      return `'${word}'`;
    }

    return `"${word.replace(/["\\$`]/g, (c) => `\\${c}`)}"`;
  }

  /**
   * Renders a command line as the lines of a case file: the `$` line, and
   * continuation lines where the line would otherwise exceed the width. A
   * line is broken only at a space between shell words (never inside a
   * quoted word); the broken line ends in ` \\` and the next is indented by
   * two spaces, as the shell and `conformance/README.md` read it. A word
   * which cannot fit on a line of its own stays on one overlong line.
   *
   * @param {string} text The command line, after `$ `.
   * @param {number} [width] The maximum line width, in columns.
   * @returns {Array<string>} The lines.
   */
  static wrapCommand(text, width = CaseWriter.LINE_WIDTH) {
    const words   = CaseWriter.#shellWords(text);
    const lines   = [];
    let   line    = '$';
    let   hasWord = false;

    for (let i = 0; i < words.length; i++) {
      const word   = words[i];
      const isLast = (i === words.length - 1);
      const tail   = isLast ? '' : ' \\';
      const joined = `${line} ${word}`;

      if (!hasWord || (joined.length + tail.length <= width)) {
        line    = joined;
        hasWord = true;
      } else {
        lines.push(`${line} \\`);
        line = `  ${word}`;
      }
    }

    lines.push(line);

    return lines;
  }

  /**
   * Splits a command line into its shell words, each as written (quotes and
   * escapes intact), so that a line can be broken between them.
   *
   * @param {string} text The command line.
   * @returns {Array<string>} The words as written.
   */
  static #shellWords(text) {
    const words = [];
    let   start = null;
    let   quote = null;

    for (let i = 0; i < text.length; i++) {
      const c = text[i];

      if (quote !== null) {
        if (c === quote) {
          quote = null;
        } else if ((c === '\\') && (quote === '"')) {
          i++;
        }
      } else if ((c === ' ') || (c === '\t')) {
        if (start !== null) {
          words.push(text.slice(start, i));
          start = null;
        }
      } else {
        if (start === null) {
          start = i;
        }
        if ((c === '\'') || (c === '"')) {
          quote = c;
        } else if (c === '\\') {
          i++;
        }
      }
    }

    if (quote !== null) {
      throw new Error(`Unbalanced quote in command: ${text}`);
    } else if (start !== null) {
      words.push(text.slice(start));
    }

    return words;
  }

  /**
   * Renders an `fvi` command line of the recognized shape.
   *
   * @param {Array<string>} args The arguments.
   * @param {string} stdinFile The file section read on stdin.
   * @param {boolean} [quoted] Whether to pipe through `quote`.
   * @returns {string} The command line, after `$ `.
   */
  static fviCommand(args, stdinFile, quoted = false) {
    const words = ['fvi', ...args.map(CaseWriter.shellWord), '<', stdinFile];
    return `${words.join(' ')}${quoted ? ' | quote' : ''}`;
  }

  static {
    Object.freeze(this);
  }
}
