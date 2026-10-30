/**
 * Parser for the conformance case files under `conformance/`, as
 * `conformance/README.md` specifies them. Runtime-neutral (no file access):
 * callers hand in the path and text of a file, plus a function which decodes
 * a `values` section's text into bytes (that takes the library's parser,
 * which this tooling does not import). The result is a {@link CaseFile}
 * holding the file sections and the commands, each with its expectations
 * resolved to bytes.
 */

/** One file section: a named file the commands may read. */
export class FileSection {
  /** @type {string} The name. */
  #name;

  /** @type {number} The 1-based line of the section's header. */
  #line;

  /** @type {Uint8Array} The content. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {number} line The line of the header.
   * @param {Uint8Array} bytes The content.
   */
  constructor(name, line, bytes) {
    this.#name  = name;
    this.#line  = line;
    this.#bytes = bytes;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The content. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {number} The line of the header. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  static {
    Object.freeze(this);
  }
}

/** One command: a command line and what it must produce. */
export class Command {
  /** @type {number} The 1-based line of the `$` line. */
  #line;

  /**
   * @type {string} The command line, after `$ `, with any continuation
   * lines joined by the backslash and newline that continued them.
   */
  #text;

  /** @type {Uint8Array} The expected stdout. */
  #stdout;

  /**
   * @type {?Uint8Array} The expected stderr, or `null` if the case says
   * nothing about it (in which case it must be empty).
   */
  #stderr;

  /** @type {number} The expected exit status. */
  #status;

  /**
   * @type {?string} The name of the file section the expected stdout was
   * taken from (a `-- < <name>` terminator), or `null` if it was written out
   * in the case.
   */
  #stdoutReference;

  /**
   * @type {{ start: number, end: number }} The expectation's place in the
   * file: the 0-based indices of its first line (the line after the `$`
   * line) and of the line after its last (the `exit` line, the last
   * terminator, or the end of the file), so that a tool can replace exactly
   * the expectation.
   */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line of the `$` line.
   * @param {string} text The command line.
   * @param {Uint8Array} stdout The expected stdout.
   * @param {?Uint8Array} stderr The expected stderr, or `null`.
   * @param {number} status The expected exit status.
   * @param {?string} stdoutReference The file section the expected stdout
   *   was taken from, or `null` if it was written out.
   * @param {{ start: number, end: number }} span The expectation's place in
   *   the file, as 0-based line indices, end exclusive.
   */
  constructor(line, text, stdout, stderr, status, stdoutReference, span) {
    this.#line            = line;
    this.#text            = text;
    this.#stdout          = stdout;
    this.#stderr          = stderr;
    this.#status          = status;
    this.#stdoutReference = stdoutReference;
    this.#span            = Object.freeze({ ...span });
    Object.freeze(this);
  }

  /** @returns {number} The line of the `$` line. */
  get line() {
    return this.#line;
  }

  /**
   * @returns {{ start: number, end: number }} The expectation's place in the
   * file, as 0-based line indices, end exclusive; see the constructor.
   */
  get span() {
    return this.#span;
  }

  /** @returns {number} The expected exit status. */
  get status() {
    return this.#status;
  }

  /**
   * @returns {Uint8Array} The expected stderr: what the case states, or
   * nothing when it states nothing.
   */
  get stderr() {
    return this.#stderr ?? new Uint8Array(0);
  }

  /** @returns {Uint8Array} The expected stdout. */
  get stdout() {
    return this.#stdout;
  }

  /**
   * @returns {boolean} Whether the expected stdout was written out in the
   * case, as opposed to taken from a file section. A `| quote` command's
   * written-out expectation is compared as a string value; one taken from a
   * file section is compared bytewise like any other.
   */
  get stdoutIsLiteral() {
    return this.#stdoutReference === null;
  }

  /**
   * @returns {?string} The name of the file section the expected stdout was
   * taken from, or `null` if it was written out in the case.
   */
  get stdoutReference() {
    return this.#stdoutReference;
  }

  /** @returns {string} The command line, after `$ `. */
  get text() {
    return this.#text;
  }

  static {
    Object.freeze(this);
  }
}

/** A parsed case file. */
export class CaseFile {
  /** @type {string} The path, as given. */
  #path;

  /** @type {Map<string, FileSection>} The file sections, by name. */
  #files;

  /** @type {ReadonlyArray<Command>} The commands, in order. */
  #commands;

  /**
   * @type {ReadonlyArray<string>} The file's lines, as the parser split
   * them (a final newline ends the last line rather than making an empty
   * one), which is what the commands' spans index into.
   */
  #lines;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path.
   * @param {Map<string, FileSection>} files The file sections.
   * @param {Array<Command>} commands The commands.
   * @param {Array<string>} lines The file's lines.
   */
  constructor(path, files, commands, lines) {
    this.#path     = path;
    this.#files    = files;
    this.#commands = Object.freeze([...commands]);
    this.#lines    = Object.freeze([...lines]);
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<Command>} The commands, in order. */
  get commands() {
    return this.#commands;
  }

  /** @returns {ReadonlyArray<string>} The file's lines; see the field. */
  get lines() {
    return this.#lines;
  }

  /** @returns {Array<FileSection>} The file sections, in order. */
  get files() {
    return [...this.#files.values()];
  }

  /** @returns {string} The path. */
  get path() {
    return this.#path;
  }

  /**
   * Gets a file section by name.
   *
   * @param {string} name The name.
   * @returns {?FileSection} The section, or `null` if there is none.
   */
  fileNamed(name) {
    return this.#files.get(name) ?? null;
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for case file paths: an area directory and a
   * file named for it, under any grouping directories.
   */
  static #PATH_REGEX = /^(?:.*\/)?([a-z][a-zA-Z0-9]*)\/\1-[a-zA-Z0-9-]+\.txt$/;

  /** @type {RegExp} Matcher for a file section header. */
  static #FILE_HEADER_REGEX = /^([^\s:#$][^\s:]*):( values)?$/;

  /** @type {RegExp} Matcher for a command line. */
  static #COMMAND_REGEX = /^\$ (.*)$/s;

  /**
   * @type {RegExp} Matcher for a block terminator, with its optional
   * `no-newline` marker or `< <name>` reference.
   */
  static #TERMINATOR_REGEX = /^--(?: (no-newline)| < (\S+))?$/;

  /** @type {RegExp} Matcher for the `stderr:` marker. */
  static #STDERR_REGEX = /^stderr:$/;

  /** @type {RegExp} Matcher for an `exit` line. */
  static #EXIT_REGEX = /^exit (0|[1-9][0-9]*)$/;

  /** @type {TextEncoder} UTF-8 encoder for text content. */
  static #ENCODER = new TextEncoder();

  /**
   * Indicates whether the given path names a case file.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isCaseFile(path) {
    return CaseFile.#PATH_REGEX.test(path);
  }

  /**
   * Parses all the given files, in order, skipping any that are not case
   * files (notably `README.md` and the fixture copies).
   *
   * @param {Array<{ path: string, text: string }>} files The files.
   * @param {Function} decodeValues Decoder for `values` sections; see
   *   {@link CaseFile.parse}.
   * @returns {Array<CaseFile>} The parsed case files.
   */
  static parseAll(files, decodeValues) {
    const result = [];

    for (const { path, text } of files) {
      if (CaseFile.isCaseFile(path)) {
        result.push(CaseFile.parse(path, text, decodeValues));
      }
    }

    return result;
  }

  /**
   * Parses one case file.
   *
   * @param {string} path The path, for error messages and identity.
   * @param {string} text The file's text.
   * @param {Function} decodeValues Called with the text of a `values`
   *   section, returning its bytes as a `Uint8Array`, or throwing an
   *   `Error` whose message says what is wrong with the text.
   * @returns {CaseFile} The parsed file.
   * @throws {Error} Thrown if the file is malformed, with the path and line.
   */
  static parse(path, text, decodeValues) {
    return new CaseFile.#Parser(path, text, decodeValues).parse();
  }

  /** The parsing state for one file. */
  static #Parser = class Parser {
    /** @type {string} The path. */
    #path;

    /** @type {Array<string>} The lines. */
    #lines;

    /** @type {Function} The `values` decoder. */
    #decodeValues;

    /** @type {number} Index of the next line to look at. */
    #at = 0;

    /** @type {Map<string, FileSection>} The file sections so far. */
    #files = new Map();

    /** @type {Array<Command>} The commands so far. */
    #commands = [];

    /**
     * Constructs an instance.
     *
     * @param {string} path The path.
     * @param {string} text The text.
     * @param {Function} decodeValues The `values` decoder.
     */
    constructor(path, text, decodeValues) {
      this.#path         = path;
      this.#lines        = text.split('\n');
      this.#decodeValues = decodeValues;

      // A trailing newline ends the last line; it is not an extra line.
      if (this.#lines[this.#lines.length - 1] === '') {
        this.#lines.pop();
      }
    }

    /**
     * Parses the file.
     *
     * @returns {CaseFile} The result.
     */
    parse() {
      while (this.#at < this.#lines.length) {
        const line = this.#lines[this.#at];

        if ((line === '') || line.startsWith('#')) {
          this.#at++;
        } else if (CaseFile.#FILE_HEADER_REGEX.exec(line)) {
          this.#parseFileSection(CaseFile.#FILE_HEADER_REGEX.exec(line) ?? []);
        } else if (CaseFile.#COMMAND_REGEX.exec(line)) {
          this.#parseCommand(CaseFile.#COMMAND_REGEX.exec(line) ?? []);
        } else {
          throw this.#error(this.#at, `Expected a file section, a command, a comment, or a blank line: ${line}`);
        }
      }

      if (this.#commands.length === 0) {
        throw this.#error(null, 'No commands.');
      }

      return new CaseFile(
        this.#path, this.#files, this.#commands, this.#lines);
    }

    /**
     * Parses a file section, starting at its header.
     *
     * @param {Array<string>} match The header's match.
     */
    #parseFileSection(match) {
      const headerAt = this.#at;
      const name     = match[1];
      const isValues = match[2] !== undefined;

      if (name === 'stderr') {
        throw this.#error(headerAt, 'A file section may not be named `stderr`.');
      } else if (this.#files.has(name)) {
        throw this.#error(headerAt, `Duplicate file section: ${name}`);
      }

      this.#at++;

      const block = this.#parseBlock(headerAt, 'file section');

      if (block.reference !== null) {
        throw this.#error(block.terminatorAt, 'A file section cannot be terminated with `-- < <name>`.');
      }

      let bytes;

      if (isValues) {
        try {
          bytes = this.#decodeValues(block.text);
        } catch (e) {
          throw this.#error(headerAt, `In the values of \`${name}\`: ${e.message}`);
        }
      } else {
        bytes = CaseFile.#ENCODER.encode(block.text);
      }

      this.#files.set(name, new FileSection(name, headerAt + 1, bytes));
    }

    /**
     * Parses a command and its expectations, starting at the `$` line. A
     * line ending in a backslash continues on the next line, as in the
     * shell; the command's text keeps the continuations as written, since
     * the shell is what joins them.
     *
     * @param {Array<string>} match The `$` line's match.
     */
    #parseCommand(match) {
      const commandAt = this.#at;
      let   text      = match[1];

      this.#at++;

      while (text.endsWith('\\')) {
        if (this.#at >= this.#lines.length) {
          throw this.#error(commandAt, 'The command continues past the end of the file.');
        }
        text += `\n${this.#lines[this.#at]}`;
        this.#at++;
      }

      const spanStart   = this.#at;
      const stdoutBlock = this.#parseBlock(commandAt, 'expected output');
      const stdout      = this.#expectationBytes(stdoutBlock);
      let   stderr      = null;
      let   status      = 0;

      if ((this.#at < this.#lines.length)
          && CaseFile.#STDERR_REGEX.test(this.#lines[this.#at])) {
        const stderrAt = this.#at;
        this.#at++;
        stderr = this.#expectationBytes(
          this.#parseBlock(stderrAt, 'expected stderr'));
      }

      if (this.#at < this.#lines.length) {
        const line = this.#lines[this.#at];

        if (/^exit\b/.test(line)) {
          const exitMatch = CaseFile.#EXIT_REGEX.exec(line);
          if (!exitMatch) {
            throw this.#error(this.#at, `Expected \`exit <status>\`: ${line}`);
          }
          status = Number(exitMatch[1]);
          this.#at++;
        }
      }

      this.#commands.push(new Command(
        commandAt + 1, text, stdout, stderr, status, stdoutBlock.reference,
        { start: spanStart, end: this.#at }));
    }

    /**
     * Parses a block of content lines up to its terminator, which the block
     * starts at the current line.
     *
     * @param {number} startAt Index of the line introducing the block, for
     *   errors.
     * @param {string} what What the block is, for errors.
     * @returns {{ text: string, reference: ?string, terminatorAt: number }}
     *   The content as text (with a trailing newline unless the terminator
     *   says `no-newline`; empty for an empty block), the name a `< <name>`
     *   terminator refers to (or `null`), and the terminator's line index.
     */
    #parseBlock(startAt, what) {
      const content = [];

      for (; this.#at < this.#lines.length; this.#at++) {
        const line  = this.#lines[this.#at];
        const match = CaseFile.#TERMINATOR_REGEX.exec(line);

        if (match) {
          const terminatorAt = this.#at;
          const noNewline    = match[1] !== undefined;
          const reference    = match[2] ?? null;

          this.#at++;

          if ((reference !== null) && (content.length !== 0)) {
            throw this.#error(terminatorAt, 'A `-- < <name>` terminator must end an empty block.');
          }

          const text = (content.length === 0)
            ? ''
            : `${content.join('\n')}${noNewline ? '' : '\n'}`;

          return { text, reference, terminatorAt };
        }

        content.push(line);
      }

      throw this.#error(startAt, `Unterminated ${what} (no \`--\` line).`);
    }

    /**
     * Resolves a parsed expectation block to bytes: its own text, or the
     * content of the file section it refers to.
     *
     * @param {{ text: string, reference: ?string, terminatorAt: number }}
     *   block The block.
     * @returns {Uint8Array} The bytes.
     */
    #expectationBytes(block) {
      if (block.reference === null) {
        return CaseFile.#ENCODER.encode(block.text);
      }

      const file = this.#files.get(block.reference);

      if (!file) {
        throw this.#error(block.terminatorAt, `No file section named \`${block.reference}\` before this line.`);
      }

      return file.bytes;
    }

    /**
     * Makes an error naming the file and a line.
     *
     * @param {?number} at The line index, or `null` for the file as a whole.
     * @param {string} message The message.
     * @returns {Error} The error.
     */
    #error(at, message) {
      const where = (at === null) ? this.#path : `${this.#path}:${at + 1}`;
      return new Error(`${where}: ${message}`);
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
