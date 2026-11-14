import { CommandSection } from './CommandSection.js';
import { FileSection } from './FileSection.js';
import { LabsFixtures } from './LabsFixtures.js';

/**
 * A parsed conformance case file, as `conformance/README.md` specifies the
 * format: its file sections and its commands, each command with its
 * expectations resolved to bytes. Runtime-neutral (no file access): the
 * parser takes the path and text of a file, plus a function which decodes
 * a `values` section's text into bytes (that takes the library's parser,
 * which this tooling does not import).
 */
export class CaseFile {
  /** @type {string} The path, as given. */
  #path;

  /** @type {Map<string, FileSection>} The file sections, by name. */
  #files;

  /** @type {ReadonlyArray<CommandSection>} The commands, in order. */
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
   * @param {Array<CommandSection>} commands The commands.
   * @param {Array<string>} lines The file's lines.
   */
  constructor(path, files, commands, lines) {
    this.#path     = path;
    this.#files    = files;
    this.#commands = Object.freeze([...commands]);
    this.#lines    = Object.freeze([...lines]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<CommandSection>} The commands, in order. */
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

  /** @type {RegExp} Matcher for the path of a `README.md`, in any directory. */
  static #README_REGEX = /(?:^|\/)README\.md$/;

  /**
   * @type {ReadonlyArray<string>} The paths of the `labs` fixture copies and
   * their provenance file.
   */
  static #LABS_PATHS = Object.freeze(
    [...LabsFixtures.ALL, LabsFixtures.PROVENANCE_NAME]
      .map((which) => LabsFixtures.relativePathOf(which)));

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
   * Indicates whether the given path, relative to the conformance directory,
   * has the form of a case file's: `<area>/<area>-<what>.txt`, under any
   * grouping directories, with `<area>` lowerCamel. Whether `<area>` is an
   * area, rather than a directory grouping areas, takes the whole set of
   * files to tell; {@link CaseFile.parseAll} checks that.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isCaseFile(path) {
    return CaseFile.#PATH_REGEX.test(path);
  }

  /**
   * Indicates whether the given path, relative to the conformance directory,
   * names one of the files kept there on purpose that are not case files: a
   * `README.md` in any directory, and the `labs` fixture copies and their
   * provenance file.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isKnownOtherFile(path) {
    return CaseFile.#README_REGEX.test(path)
      || CaseFile.#LABS_PATHS.includes(path);
  }

  /**
   * Parses all the files under the conformance directory, in order, after
   * checking every path. A known other file (see
   * {@link CaseFile.isKnownOtherFile}) is passed over; every other file must
   * be a case file, in an area directory, which is one holding no other area.
   *
   * @param {Array<{ path: string, text: string }>} files The files, with
   *   paths relative to the conformance directory.
   * @param {Function} decodeValues Decoder for `values` sections; see
   *   {@link CaseFile.parse}.
   * @returns {Array<CaseFile>} The parsed case files.
   * @throws {Error} Thrown for the first file which is neither a known other
   *   file nor a case file in an area directory, naming it.
   */
  static parseAll(files, decodeValues) {
    const cases = files.filter(({ path }) => {
      if (CaseFile.isCaseFile(path)) {
        return true;
      } else if (CaseFile.isKnownOtherFile(path)) {
        return false;
      }

      throw CaseFile.#pathError(path);
    });

    // Every directory above an area directory groups areas, so a case file
    // directly in one is misplaced.
    const groups = new Set();

    for (const { path } of cases) {
      const dirs = path.split('/').slice(0, -2);

      for (let i = 1; i <= dirs.length; i++) {
        groups.add(dirs.slice(0, i).join('/'));
      }
    }

    for (const { path } of cases) {
      if (groups.has(path.slice(0, path.lastIndexOf('/')))) {
        throw CaseFile.#pathError(path);
      }
    }

    return cases.map(
      ({ path, text }) => CaseFile.parse(path, text, decodeValues));
  }

  /**
   * Parses one case file.
   *
   * @param {string} path The path, for error messages and identity.
   * @param {string} text The file's text.
   * @param {Function} decodeValues Called with the text of a `values`
   *   section, returning its bytes as a `Uint8Array`, or throwing an
   *   `Error` whose message states what is wrong with the text.
   * @returns {CaseFile} The parsed file.
   * @throws {Error} Thrown if the file is malformed, with the path and line.
   */
  static parse(path, text, decodeValues) {
    return new CaseFile.#Parser(path, text, decodeValues).parse();
  }

  /**
   * Makes the error for a path which is neither a known other file nor a
   * case file in an area directory.
   *
   * @param {string} path The path.
   * @returns {Error} The error.
   */
  static #pathError(path) {
    return new Error(`${path}: Not a case file path: expected <area>/<area>-<what>.txt, with <area> a lowerCamel directory holding no other area.`);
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

    /** @type {Array<CommandSection>} The commands so far. */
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

      this.#commands.push(new CommandSection(
        commandAt + 1, text, stdout, stderr, status, stdoutBlock.reference,
        { start: spanStart, end: this.#at }));
    }

    /**
     * Parses a block of content lines, from the current line up to its
     * terminator.
     *
     * @param {number} startAt Index of the line introducing the block, for
     *   errors.
     * @param {string} what What the block is, for errors.
     * @returns {{ text: string, reference: ?string, terminatorAt: number }}
     *   The content as text (with a trailing newline unless the terminator
     *   is `-- no-newline`; empty for an empty block), the name a `< <name>`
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
