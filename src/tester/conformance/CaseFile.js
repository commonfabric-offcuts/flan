import { CommandSection } from './CommandSection.js';
import { HostNeeds } from './HostNeeds.js';
import { LabsFixtures } from './LabsFixtures.js';
import { NamedFile } from './NamedFile.js';

/**
 * @typedef {{ path: string, text: ?string }} SourceFile A file under the
 *   conformance directory: its path, relative to that directory, and its
 *   text, or `null` if it is not a regular file of valid UTF-8.
 */

/**
 * A parsed conformance case, as `conformance/README.md` specifies the format:
 * a case file, with the other files of the case directory it is in, if it is in
 * one. It has the case's files (the file sections of the case file, and the
 * directory's other files) and its commands, each with its expectations
 * resolved to bytes. Runtime-neutral (no file access): the parser takes the
 * path and text of the case file, and of each other file in the directory, plus
 * a function which decodes a `values` section's text into bytes (that takes the
 * library's parser, which this tooling does not import).
 */
export class CaseFile {
  /** @type {string} The case file's path, as given. */
  #path;

  /**
   * @type {Map<string, NamedFile>} The case's files, by name: the file
   * sections, in order, and then the files of the case directory.
   */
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
   * @param {string} path The case file's path.
   * @param {Map<string, NamedFile>} files The case's files.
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

  /**
   * @returns {Array<NamedFile>} The case's files: the file sections, in
   * order, and then the files of the case directory.
   */
  get files() {
    return [...this.#files.values()];
  }

  /** @returns {string} The case's name; see {@link CaseFile.nameOf}. */
  get name() {
    return CaseFile.nameOf(this.#path);
  }

  /** @returns {string} The case file's path. */
  get path() {
    return this.#path;
  }

  /**
   * Gets one of the case's files by name, whether it is a file section or in
   * the case directory.
   *
   * @param {string} name The name.
   * @returns {?NamedFile} The file, or `null` if there is none.
   */
  fileNamed(name) {
    return this.#files.get(name) ?? null;
  }

  //
  // Static members
  //

  /** @type {string} The suffix of every case file, and of no other file. */
  static SUFFIX = '.case.txt';

  /** @type {string} The name of the case file in every case directory. */
  static MAIN_NAME = `main${CaseFile.SUFFIX}`;

  /** @type {string} The two forms of a case file's path, for messages. */
  static PATH_FORMS =
    `<area>/<area>-<what>${CaseFile.SUFFIX} or <area>/<area>-<what>/${CaseFile.MAIN_NAME}`;

  /**
   * @type {RegExp} Matcher for the path of anything under a case directory,
   * at any depth: the directory's own path (an area directory and a directory
   * named for it, under any grouping directories), and the rest. Of
   * directories within one another, it finds the outermost.
   */
  static #DIRECTORY_REGEX =
    /^((?:.*?\/)??([a-z][a-zA-Z0-9]*)\/\2-[a-zA-Z0-9-]+)\/(.+)$/;

  /**
   * @type {RegExp} Matcher for the path of a text file named for a case, with
   * the case's name and the suffix, which is a case file's or just `.txt`.
   */
  static #NAMED_TXT_REGEX =
    /^((?:.*\/)?([a-z][a-zA-Z0-9]*)\/\2-[a-zA-Z0-9-]+)((?:\.case)?\.txt)$/;

  /**
   * @type {ReadonlyArray<string>} The suffixes a file in a case directory may
   * have.
   */
  static #DIRECTORY_SUFFIXES = Object.freeze([
    '.fval', '.fval1', '.flan', '.fvj1', '.json', '.jsonc', '.txt'
  ]);

  /** @type {RegExp} Matcher for the path of a `README.md`, in any directory. */
  static #README_REGEX = /(?:^|\/)README\.md$/;

  /**
   * @type {ReadonlyArray<string>} The paths of the `labs` fixture copies and
   * their provenance file.
   */
  static #LABS_PATHS = Object.freeze(
    [...LabsFixtures.ALL, LabsFixtures.PROVENANCE_NAME]
      .map((which) => LabsFixtures.relativePathOf(which)));

  /** @type {RegExp} Matcher for the name of one of a case's files. */
  static #FILE_NAME_REGEX = /^[a-zA-Z0-9][-._a-zA-Z0-9]*$/;

  /**
   * @type {RegExp} Matcher for a file section header, with any name at all, so
   * that one which is not legal is reported as that.
   */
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

  /**
   * @type {RegExp} Matcher for a `requires` line, with whatever follows the
   * word, so that one which is not well-formed is reported as that.
   */
  static #REQUIRES_REGEX = /^requires(?:\s(.*))?$/;

  /** @type {RegExp} Matcher for an `exit` line. */
  static #EXIT_REGEX = /^exit (0|[1-9][0-9]*)$/;

  /** @type {TextEncoder} UTF-8 encoder for text content. */
  static #ENCODER = new TextEncoder();

  /**
   * Gets the path of a case's case file, when the case is a directory.
   *
   * @param {string} name The case's name; see {@link CaseFile.nameOf}.
   * @returns {string} The path.
   */
  static directoryFormOf(name) {
    return `${name}/${CaseFile.MAIN_NAME}`;
  }

  /**
   * Gets the reason a text may not be a file of its own in a case directory,
   * if there is one: that it is _fragile_, which is to say that its bytes are
   * ones an editor changes when it saves a file, or does not show. Such a text
   * is given by a file section instead.
   *
   * @param {string} text The text.
   * @returns {?string} What is so of the text, as a clause to follow a colon
   *   (`it is empty`), or `null` if the text may be a file of its own.
   */
  static fragilityOf(text) {
    if (text === '') {
      return 'it is empty';
    } else if (text.startsWith('\ufeff')) {
      return 'it begins with a byte-order mark';
    } else if (!text.endsWith('\n')) {
      return 'it does not end with a newline';
    } else if (text.startsWith('\n')) {
      return 'it begins with a blank line';
    } else if (text.endsWith('\n\n')) {
      return 'it ends with a blank line';
    } else if (text.includes('\t')) {
      return 'it has a tab';
    } else if (/(?!\n)\p{Cc}/u.test(text)) {
      return 'it has a control character';
    } else if (/(?!\n)\s(?:\n|$)/.test(text)) {
      return 'it has whitespace at the end of a line';
    }

    return null;
  }

  /**
   * Indicates whether the given path, relative to the conformance directory,
   * has the form of that of a case's file in its case directory, other than
   * the case file: `<area>/<area>-<what>/<name>`, under any grouping
   * directories, with `<name>` a name that a file there may have (see
   * {@link CaseFile.nameProblemOf}), ending with one of the suffixes of the
   * files of a case. Whether the directory has a case file takes the whole set
   * of files to tell; {@link CaseFile.parseEach} checks that.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isCaseDirectoryFile(path) {
    const name = CaseFile.#DIRECTORY_REGEX.exec(path)?.[3] ?? null;

    return (name !== null) && (CaseFile.#directoryNameProblem(name) === null);
  }

  /**
   * Indicates whether the given path, relative to the conformance directory,
   * has the form of a case file's: `<area>/<area>-<what>.case.txt` or
   * `<area>/<area>-<what>/main.case.txt`, under any grouping directories, with
   * `<area>` lowerCamel. Whether `<area>` is an area, rather than a directory
   * grouping areas, and whether the case has only one case file, takes the
   * whole set of files to tell; {@link CaseFile.parseEach} checks that.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isCaseFile(path) {
    const inDirectory = CaseFile.#DIRECTORY_REGEX.exec(path);

    return (inDirectory === null)
      ? CaseFile.#NAMED_TXT_REGEX.exec(path)?.[3] === CaseFile.SUFFIX
      : inDirectory[3] === CaseFile.MAIN_NAME;
  }

  /**
   * Indicates whether a case is a directory, rather than a single file.
   *
   * @param {string} path The case file's path.
   * @returns {boolean} `true` iff it is.
   */
  static isDirectoryForm(path) {
    return path.endsWith(`/${CaseFile.MAIN_NAME}`);
  }

  /**
   * Indicates whether the given path, relative to the conformance directory,
   * names one of the files kept there on purpose that are not a case's: a
   * `README.md`, in any directory but a case directory, and the `labs` fixture
   * copies and their provenance file.
   *
   * @param {string} path The path.
   * @returns {boolean} `true` iff it does.
   */
  static isKnownOtherFile(path) {
    return CaseFile.#LABS_PATHS.includes(path)
      || (CaseFile.#README_REGEX.test(path)
        && !CaseFile.#DIRECTORY_REGEX.test(path));
  }

  /**
   * Gets the name of a case, `<area>/<area>-<what>` under its grouping
   * directories, which is the same whether the case is a single file or a
   * directory. If it is a directory, this is that directory's path.
   *
   * @param {string} path The case file's path.
   * @returns {string} The name.
   */
  static nameOf(path) {
    const ending = CaseFile.isDirectoryForm(path)
      ? `/${CaseFile.MAIN_NAME}`
      : CaseFile.SUFFIX;

    return path.slice(0, -ending.length);
  }

  /**
   * Gets what is wrong with a name for one of a case's files, whether a file
   * section's or that of a file in the case directory other than the case
   * file: that it is not a legal one, that it has the suffix of a case file, or
   * that a file system which ignores case (macOS's, usually) would take it for
   * another of the names. A legal name is ASCII, so that there is only one way
   * to write it, and nothing in it is special to a shell or a file system.
   *
   * @param {string} name The name.
   * @param {Iterable<string>} [others] The names of the case's other files,
   *   the case file left out.
   * @returns {?string} A message, or `null` if nothing is.
   */
  static nameProblemOf(name, others = []) {
    if (!CaseFile.#FILE_NAME_REGEX.test(name)) {
      return `The name of a file must be of ASCII letters, digits, \`.\`, \`_\`, and \`-\`, and begin with a letter or digit; got \`${name}\`.`;
    }

    const lower = name.toLowerCase();

    if (lower.endsWith(CaseFile.SUFFIX)) {
      return `Cannot use the name \`${name}\`: only a case file may end with \`${CaseFile.SUFFIX}\`, and it must be ${CaseFile.PATH_FORMS}.`;
    }

    for (const other of others) {
      if (other.toLowerCase() === lower) {
        return `The names of a case's files must differ by more than case; got \`${other}\` and \`${name}\`.`;
      }
    }

    return null;
  }

  /**
   * Parses one case.
   *
   * @param {string} path The case file's path, for error messages and identity.
   * @param {?string} text The file's text, or `null` if it is not a regular
   *   file of valid UTF-8, which is an error.
   * @param {Function} decodeValues Called with the text of a `values`
   *   section, returning its bytes as a `Uint8Array`, or throwing an
   *   `Error` whose message states what is wrong with the text.
   * @param {ReadonlyArray<SourceFile>} [directoryFiles] Everything else in the
   *   case directory that the case file is in. A case which is a single file
   *   has none.
   * @returns {CaseFile} The parsed case.
   * @throws {Error} Thrown if the file is malformed, with the path and line,
   *   or if a file in the case directory is one that may not be there, with
   *   that file's path.
   */
  static parse(path, text, decodeValues, directoryFiles = []) {
    if (text === null) {
      throw new Error(`${path}: Not a regular file of valid UTF-8.`);
    }

    return new CaseFile.#Parser(path, text, decodeValues, directoryFiles)
      .parse();
  }

  /**
   * Parses all the files under the conformance directory, in order, after
   * checking every path, as {@link CaseFile.parseEach} does, and requires
   * that nothing be wrong with any.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @param {Function} decodeValues Decoder for `values` sections; see
   *   {@link CaseFile.parse}.
   * @returns {Array<CaseFile>} The parsed cases.
   * @throws {Error} Thrown for the first file whose path is wrong, or, if
   *   none is, for the first case which is malformed, naming it.
   */
  static parseAll(files, decodeValues) {
    const { cases, errors } = CaseFile.#group(files);

    for (const error of errors.values()) {
      throw error;
    }

    return cases.map(({ path, text, directoryFiles }) =>
      CaseFile.parse(path, text, decodeValues, directoryFiles));
  }

  /**
   * Parses all the files under the conformance directory, each case file with
   * the other files of its case directory, if it is in one, and reports on each
   * case. A known other file (see {@link CaseFile.isKnownOtherFile}) is passed
   * over; every other file must be a case by itself, or be in a case directory,
   * which is one with a case file in it. Either is in an area directory, which
   * is one holding no other area, and no case may be both.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @param {Function} decodeValues Decoder for `values` sections; see
   *   {@link CaseFile.parse}.
   * @returns {Array<{ path: string, caseFile: ?CaseFile, error: ?Error }>}
   *   A result for each case, in order, with the case file's path and what it
   *   parsed to or the error (one in another file of the case directory
   *   included), and, before those, one for each file whose path is wrong,
   *   with the error.
   */
  static parseEach(files, decodeValues) {
    const { cases, errors } = CaseFile.#group(files);

    /** @type {Array<{ path: string, caseFile: ?CaseFile, error: ?Error }>} */
    const result = [...errors].map(
      ([path, error]) => ({ path, caseFile: null, error }));

    for (const { path, text, directoryFiles } of cases) {
      try {
        const caseFile =
          CaseFile.parse(path, text, decodeValues, directoryFiles);
        result.push({ path, caseFile, error: null });
      } catch (e) {
        const error = (e instanceof Error) ? e : new Error(String(e));
        result.push({ path, caseFile: null, error });
      }
    }

    return result;
  }

  /**
   * Gets what is wrong with the name of a file in a case directory other than
   * the case file, taken by itself.
   *
   * @param {string} name The name: the file's path, relative to the case
   *   directory.
   * @returns {?string} A message, or `null` if nothing is.
   */
  static #directoryNameProblem(name) {
    if (name.includes('/')) {
      const message = 'Cannot have a subdirectory in a case directory.';

      return name.endsWith(CaseFile.SUFFIX)
        ? `${message} A case file must be ${CaseFile.PATH_FORMS}.`
        : message;
    }

    const problem = CaseFile.nameProblemOf(name);

    if (problem !== null) {
      return problem;
    }

    const suffixes = CaseFile.#DIRECTORY_SUFFIXES;

    if (!suffixes.some((s) => name.endsWith(s))) {
      const list = suffixes.map((s) => `\`${s}\``).join(', ');
      return `The name of a file in a case directory must end with one of ${list}.`;
    }

    return null;
  }

  /**
   * Checks the path of every file, and gathers each case file with everything
   * else under its case directory, if it is in one.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @returns {{ cases: Array<{ path: string, text: ?string, directoryFiles:
   *   Array<SourceFile> }>, errors: Map<string, Error> }} The cases, in
   *   order, and the error for each file whose path is wrong, by path.
   */
  static #group(files) {
    const cases       = new Map();
    const directories = new Map();
    const errors      = new Map();

    const addError = (path, message) => {
      errors.set(path, new Error(`${path}: ${message}`));
    };

    for (const file of files) {
      const { path, text } = file;
      const directory      = CaseFile.#DIRECTORY_REGEX.exec(path)?.[1] ?? null;

      // Everything under a case directory is taken as the case's, a
      // `README.md` or what looks like another case included, so that the
      // parser reports whatever may not be there.
      if (CaseFile.isCaseFile(path)) {
        cases.set(path, { path, text, directoryFiles: [] });
      } else if (directory !== null) {
        const inDirectory = directories.get(directory) ?? [];
        inDirectory.push(file);
        directories.set(directory, inDirectory);
      } else if (!CaseFile.isKnownOtherFile(path)) {
        addError(path, CaseFile.#pathProblem(path));
      }
    }

    // Every directory above an area directory groups areas, so a case
    // directly in one is misplaced.
    const groups = new Set();

    for (const path of cases.keys()) {
      const dirs = CaseFile.nameOf(path).split('/').slice(0, -2);

      for (let i = 1; i <= dirs.length; i++) {
        groups.add(dirs.slice(0, i).join('/'));
      }
    }

    for (const path of cases.keys()) {
      const name          = CaseFile.nameOf(path);
      const directoryForm = CaseFile.directoryFormOf(name);

      if (groups.has(name.slice(0, name.lastIndexOf('/')))) {
        addError(path, CaseFile.#pathProblem(path));
      } else if (path === directoryForm) {
        continue;
      } else if (cases.has(directoryForm)) {
        const message =
          `A case must have only one case file; got ${path} and ${directoryForm}.`;

        addError(path, message);
        addError(directoryForm, message);
      } else if (directories.has(name)) {
        addError(path,
          `The case file of a case with a directory must be in it: ${directoryForm}`);
      }
    }

    for (const [directory, directoryFiles] of directories) {
      const directoryForm = CaseFile.directoryFormOf(directory);
      const found         = cases.get(directoryForm);

      if (found) {
        found.directoryFiles = directoryFiles;
      } else {
        for (const { path } of directoryFiles) {
          addError(path,
            `A case directory must have a case file: ${directoryForm}`);
        }
      }
    }

    return {
      cases: [...cases.values()].filter(({ path }) => !errors.has(path)),
      errors
    };
  }

  /**
   * Gets what is wrong with a path which is neither a known other file's nor
   * that of a case's file in an area directory. For a text file named for a
   * case, but without a case file's suffix, which is an easy mistake for
   * someone writing a case, it states the path the file should have.
   *
   * @param {string} path The path.
   * @returns {string} The message.
   */
  static #pathProblem(path) {
    const match = CaseFile.#NAMED_TXT_REGEX.exec(path);

    return ((match === null) || (match[3] === CaseFile.SUFFIX))
      ? `Not where a file of a case may be: expected ${CaseFile.PATH_FORMS} for a case file, or <area>/<area>-<what>/<name> for another file of the case, with <area> a lowerCamel directory holding no other area.`
      : `A case file must end with \`${CaseFile.SUFFIX}\`: ${match[1]}${CaseFile.SUFFIX}`;
  }

  /** The parsing state for one case. */
  static #Parser = class Parser {
    /** @type {string} The case file's path. */
    #path;

    /** @type {Array<string>} The lines. */
    #lines;

    /** @type {Function} The `values` decoder. */
    #decodeValues;

    /** @type {number} Index of the next line to look at. */
    #at = 0;

    /** @type {Map<string, NamedFile>} The file sections so far. */
    #files = new Map();

    /** @type {Map<string, NamedFile>} The case directory's other files. */
    #directoryFiles;

    /** @type {Array<CommandSection>} The commands so far. */
    #commands = [];

    /**
     * Constructs an instance.
     *
     * @param {string} path The case file's path.
     * @param {string} text The text.
     * @param {Function} decodeValues The `values` decoder.
     * @param {ReadonlyArray<SourceFile>} directoryFiles Everything else in the
     *   case directory.
     */
    constructor(path, text, decodeValues, directoryFiles) {
      this.#path         = path;
      this.#lines        = text.split('\n');
      this.#decodeValues = decodeValues;

      this.#directoryFiles = Parser.#sectionsOf(path, directoryFiles);

      // A trailing newline ends the last line; it is not an extra line.
      if (this.#lines[this.#lines.length - 1] === '') {
        this.#lines.pop();
      }
    }

    //
    // Instance members
    //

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
        } else if (CaseFile.#REQUIRES_REGEX.exec(line)) {
          const needs = this.#parseRequires(
            CaseFile.#REQUIRES_REGEX.exec(line) ?? []);

          this.#parseCommand(
            CaseFile.#COMMAND_REGEX.exec(this.#lines[this.#at]) ?? [], needs);
        } else {
          throw this.#error(this.#at, `Expected a file section, a command, a comment, or a blank line: ${line}`);
        }
      }

      if (this.#commands.length === 0) {
        throw this.#error(null, 'No commands.');
      }

      const files = new Map([...this.#files, ...this.#directoryFiles]);

      return new CaseFile(this.#path, files, this.#commands, this.#lines);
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
      } else if (this.#directoryFiles.has(name)) {
        throw this.#error(headerAt, `Duplicate file: \`${name}\` is also in the case directory.`);
      }

      const nameProblem = CaseFile.nameProblemOf(
        name, [...this.#files.keys(), ...this.#directoryFiles.keys()]);

      if (nameProblem !== null) {
        throw this.#error(headerAt, nameProblem);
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

      const span = { start: headerAt, end: this.#at };

      this.#files.set(name, new NamedFile(name, bytes, span, null));
    }

    /**
     * Parses a `requires` line, which a command's `$` line has to follow.
     *
     * @param {Array<string>} match The line's match.
     * @returns {Array<string>} The needs which it names.
     */
    #parseRequires(match) {
      const names   = (match[1] ?? '').split(' ').filter((n) => n !== '');
      const problem = HostNeeds.problemOf(names);

      if (problem !== null) {
        throw this.#error(this.#at, problem);
      }

      this.#at++;

      if (!CaseFile.#COMMAND_REGEX.test(this.#lines[this.#at] ?? '')) {
        throw this.#error(this.#at - 1, 'A `requires` line must be directly before the `$` line of a command.');
      }

      return names;
    }

    /**
     * Parses a command and its expectations, starting at the `$` line. A
     * line ending in a backslash continues on the next line, as in the
     * shell; the command's text keeps the continuations as written, since
     * the shell is what joins them.
     *
     * @param {Array<string>} match The `$` line's match.
     * @param {ReadonlyArray<string>} [needs] What the command needs of its
     *   host.
     */
    #parseCommand(match, needs = []) {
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
      let   stderrBlock = null;
      let   stderr      = null;
      let   status      = 0;

      if ((this.#at < this.#lines.length)
          && CaseFile.#STDERR_REGEX.test(this.#lines[this.#at])) {
        const stderrAt = this.#at;
        this.#at++;
        stderrBlock = this.#parseBlock(stderrAt, 'expected stderr');
        stderr      = this.#expectationBytes(stderrBlock);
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
        stderrBlock?.reference ?? null, { start: spanStart, end: this.#at },
        needs));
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
     * content of the file it refers to, which is a file section before it or
     * a file in the case directory.
     *
     * @param {{ text: string, reference: ?string, terminatorAt: number }}
     *   block The block.
     * @returns {Uint8Array} The bytes.
     */
    #expectationBytes(block) {
      if (block.reference === null) {
        return CaseFile.#ENCODER.encode(block.text);
      }

      const name = block.reference;
      const file = this.#files.get(name) ?? this.#directoryFiles.get(name);

      if (!file) {
        throw this.#error(block.terminatorAt, `No file named \`${name}\` in the case directory or in a file section before this line.`);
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

    //
    // Static members
    //

    /**
     * Checks the files of a case directory other than the case file, and makes
     * them into `NamedFile`s.
     *
     * @param {string} path The case file's path.
     * @param {ReadonlyArray<SourceFile>} directoryFiles Everything else in the
     *   case directory.
     * @returns {Map<string, NamedFile>} The files, by name.
     * @throws {Error} Thrown for the first file that may not be there.
     */
    static #sectionsOf(path, directoryFiles) {
      const prefix = `${CaseFile.nameOf(path)}/`;
      const result = new Map();

      for (const { path: sourcePath, text } of directoryFiles) {
        const error = (message) => new Error(`${sourcePath}: ${message}`);

        if (!(CaseFile.isDirectoryForm(path)
            && sourcePath.startsWith(prefix))) {
          throw error(`Not in the case directory of ${path}.`);
        }

        const name        = sourcePath.slice(prefix.length);
        const nameProblem = CaseFile.#directoryNameProblem(name)
          ?? CaseFile.nameProblemOf(name, result.keys());

        if (nameProblem !== null) {
          throw error(nameProblem);
        } else if (text === null) {
          throw error('Not a regular file of valid UTF-8. Bytes which are not text must be in a `values` section of the case file.');
        }

        const fragility = CaseFile.fragilityOf(text);

        if (fragility !== null) {
          throw error(`Cannot be a file of its own: ${fragility}. It must be a file section of the case file.`);
        }

        result.set(name, new NamedFile(
          name, CaseFile.#ENCODER.encode(text), null, sourcePath));
      }

      return result;
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
