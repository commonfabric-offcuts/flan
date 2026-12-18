import { CommandLine } from './CommandLine.js';
import { SyntaxInput } from './SyntaxInput.js';

/** @typedef {import('./CaseFile.js').CaseFile} CaseFile */
/**
 * @typedef {{ name: string, path: string, syntax: ?string }} TypeReading A
 *   file section which a command reads directly: its name, the path by which an
 *   error names it, and the syntax it is read in (`null` for any other than
 *   the ones here).
 */

/**
 * Finder of the conformance suite's texts in one syntax, for checking that
 * another parser of that syntax (an editor's grammar) takes every one. A file
 * section is a text in the syntax its name's suffix states, and each must
 * parse, except for these, which the case file's commands tell apart:
 *
 * * One in which a command expects a syntax error, when it reads the section
 *   in that syntax: the expected stderr locates the error in the section. (A
 *   `.flan` section fed to `fvi` as FVAL1 input says nothing of it as Flan.)
 *   But if another command reads the section in that syntax and succeeds, the
 *   section is well-formed, and what the first refuses is something else, such
 *   as a second value where it takes only one.
 * * One which no command gets as far as reading: every command that names it
 *   stops first at a syntax error in another section.
 *
 * Whatever the commands do not settle must parse. So a section that no
 * command names, such as a program which another program opens, is skipped
 * only if an expected error is located in it by name, and one which is
 * malformed for a reason that cannot be seen here fails the check, rather
 * than being passed over. Runtime-neutral.
 */
export class SyntaxInputs {
  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} The syntaxes, each
   * with the suffixes of the file sections written in it. (A `.fval1` section
   * is a Flan AST, as FVAL1 text.)
   */
  static #SUFFIXES = new Map([
    ['flan',  Object.freeze(['.flan'])],
    ['fval1', Object.freeze(['.fval', '.fval1'])]
  ]);

  /**
   * @type {ReadonlyMap<string, string>} The syntaxes by the name of the
   * `fvi --read-format` which reads them.
   */
  static #READ_FORMATS = new Map([
    ['flan-code', 'flan'],
    ['fval1',     'fval1']
  ]);

  /**
   * @type {ReadonlyMap<string, RegExp>} Matchers for a command-line program
   * which reads its input in a syntax, by the syntax: it names the data format.
   */
  static #PROGRAM_FORMATS = new Map([
    ['flan',  /\bflanCode\b/],
    ['fval1', /\bfval1\b/]
  ]);

  /**
   * @type {RegExp} Matcher for a line of stderr with a syntax error's
   * location: a point, where a runtime error's is an extent unless it is at a
   * single character. Of those, this leaves out the likely one, an unbound
   * variable with a one-letter name.
   */
  static #SYNTAX_ERROR_REGEX =
    /^(?:fvi: --tty: )?([^\s:]+):[0-9]+:[0-9]+: (?!Unbound variable: )/;

  /** @type {string} The skip reason for an expected syntax error. */
  static #REJECTED = 'is a syntax error which a command expects';

  /** @type {string} The skip reason for a section never read. */
  static #UNREAD =
    'is named only by commands which stop at a syntax error in another file';

  /** @type {ReadonlyArray<string>} The names of the syntaxes. */
  static SYNTAXES = Object.freeze([...SyntaxInputs.#SUFFIXES.keys()]);

  /**
   * Gets the texts in the given syntax, skipped ones included, in order.
   *
   * @param {ReadonlyArray<CaseFile>} caseFiles The case files.
   * @param {string} syntax The syntax, one of {@link SyntaxInputs.SYNTAXES}.
   * @returns {Array<SyntaxInput>} The texts.
   */
  static of(caseFiles, syntax) {
    const suffixes = SyntaxInputs.#SUFFIXES.get(syntax);

    if (!suffixes) {
      throw new Error(`Unknown syntax: ${syntax}`);
    }

    const result = [];

    for (const file of caseFiles) {
      const dir = file.path.replace(/\.txt$/, '');

      for (const { name, bytes } of file.files) {
        if (suffixes.some((s) => name.endsWith(s))) {
          const reason = SyntaxInputs.#skipReason(file, name, syntax);
          result.push(new SyntaxInput(`${dir}/${name}`, bytes, reason));
        }
      }
    }

    return result;
  }

  /**
   * Gets the path in which a command's expected stderr locates a syntax error.
   *
   * @param {Uint8Array} stderr The expected stderr.
   * @returns {?string} The path, or `null` if it expects no syntax error.
   */
  static #errorPath(stderr) {
    for (const line of new TextDecoder().decode(stderr).split('\n')) {
      const match = SyntaxInputs.#SYNTAX_ERROR_REGEX.exec(line);

      if (match) {
        return match[1];
      }
    }

    return null;
  }

  /**
   * Gets the file sections a command line reads directly, as far as its shape
   * tells, in the order it reads them.
   *
   * @param {CommandLine} line The command line.
   * @returns {Array<TypeReading>} The readings.
   */
  static #readings(line) {
    const option = (name) => line.args
      .filter((arg) => arg.startsWith(`--${name}=`))
      .map((arg) => arg.slice(name.length + 3));
    const has    = (name) => line.args.some(
      (arg) => (arg === `--${name}`) || arg.startsWith(`--${name}=`));
    const result = [];

    // Adds the reading of a file, where `-` (or `null`) is stdin.
    const add = (path, syntax) => {
      const isStdin = (path === null) || (path === '-');
      const name    = isStdin ? line.stdinFile : path;

      if (name !== null) {
        result.push({ name, path: isStdin ? 'stdin' : name, syntax });
      }
    };

    // A program file is Flan, or a Flan AST as FVAL1 text.
    const addProgram = (path) => {
      const name = (path === '-') ? line.stdinFile : path;
      add(path, name?.endsWith('.fval1') ? 'fval1' : 'flan');
    };

    if (line.tool === 'flan') {
      if (has('eval')) {
        const text    = line.args.join('\n');
        const formats = [...SyntaxInputs.#PROGRAM_FORMATS]
          .filter(([, regex]) => regex.test(text))
          .map(([syntax]) => syntax);
        add(null, (formats.length === 1) ? formats[0] : null);
      } else {
        const program = line.args.find(
          (arg) => (arg === '-') || !arg.startsWith('-'));

        if (program !== undefined) {
          addProgram(program);
        }
      }

      return result;
    }

    option('load-from').forEach(addProgram);

    for (const value of option('tty')) {
      if (value.startsWith('@') && value.includes('.')) {
        add(value.slice(1), 'fval1');
      }
    }

    if (!has('no-read') && !has('read-value')) {
      const format = (option('read-format')[0] ?? 'fval1').split(':')[0];
      const syntax = SyntaxInputs.#READ_FORMATS.get(format) ?? null;
      const from   = option('read-from');

      ((from.length === 0) ? [null] : from).forEach((p) => add(p, syntax));
    }

    return result;
  }

  /**
   * Determines why to skip a file section, if it is to be skipped.
   *
   * @param {CaseFile} file The case file.
   * @param {string} name The section's name.
   * @param {string} syntax The syntax it is written in.
   * @returns {?string} The reason, or `null` if it must parse.
   */
  static #skipReason(file, name, syntax) {
    const nameRegex = SyntaxInputs.#wordRegex(name);
    const fromRegex = SyntaxInputs.#wordRegex(`--read-from=${name}`);
    let   rejected  = false;
    let   named     = 0;
    let   stopped   = 0;

    for (const { text, status, stderr } of file.commands) {
      const line      = CommandLine.recognize(text);
      const errorPath = SyntaxInputs.#errorPath(stderr);
      const all       = (line === null) ? [] : SyntaxInputs.#readings(line);
      const readings  = all.filter((r) => r.name === name);
      const inSyntax  = readings.filter((r) => r.syntax === syntax);

      if (inSyntax.some((r) => r.path === errorPath)) {
        rejected = true;
      } else if ((inSyntax.length !== 0) && (status === 0)) {
        return null;
      } else if ((readings.length === 0) && (errorPath === name)
          && !fromRegex.test(text)) {
        // A shell pipeline, or a program which the command runs, reads the
        // section, and the error is in it as what its suffix states. (What
        // `--read-from` in a pipeline reads it as is not known here.)
        rejected = true;
      }

      if (nameRegex.test(text)) {
        const at      = all.findIndex((r) => r.name === name);
        const errorAt = all.findIndex((r) => r.path === errorPath);

        named++;

        if ((errorPath !== null) && (errorPath !== name)
            && (file.fileNamed(errorPath) !== null)
            && ((at === -1) || (errorAt < at))) {
          stopped++;
        }
      }
    }

    if (rejected) {
      return SyntaxInputs.#REJECTED;
    }

    return ((named !== 0) && (named === stopped)) ? SyntaxInputs.#UNREAD : null;
  }

  /**
   * Makes a matcher for a text in a command line where it is not part of a
   * longer file name.
   *
   * @param {string} text The text.
   * @returns {RegExp} The matcher.
   */
  static #wordRegex(text) {
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\w.-])${escaped}(?![\\w.-])`);
  }

  static {
    Object.freeze(this);
  }
}
