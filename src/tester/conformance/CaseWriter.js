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
   * Adds a comment line.
   *
   * @param {string} text The comment text.
   */
  comment(text) {
    this.#blank();
    this.#lines.push(`# ${text}`);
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
    this.#lines.push(`$ ${text}`);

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
