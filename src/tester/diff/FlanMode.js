import { CONFORMANCE_FILES } from '../conformance/generated/files.js';
import { BaseMode } from './BaseMode.js';
import { CorpusItem } from './CorpusItem.js';
import { Invocation } from './Invocation.js';
import { ProjectText } from './ProjectText.js';

/**
 * One of the ways the diff tool runs each corpus item through `flan`. An item
 * which is a program is run in each way `flan` takes a program: as the argument
 * of `--eval`, on stdin, and as a file. One which is a project is run with a
 * file for the program and each module, by `flan` itself, and by a program
 * which gives the project's code to a vat. Both are also given as files with
 * `--check`. An item which is a value's text is run in one mode,
 * `data-formats`, by a program which holds the text, reads it with the data
 * format it is in, and writes the value with each of the data formats, or the
 * message of the error which that is.
 */
export class FlanMode extends BaseMode {
  /**
   * @type {(input: CorpusItem) => Invocation} Function that makes the
   * invocation of an item.
   */
  #invoke;

  /**
   * @type {(input: CorpusItem) => boolean} Function that tells whether the
   * mode runs an item.
   */
  #isFor;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {string} description What it does.
   * @param {(input: CorpusItem) => boolean} isFor Function that tells whether
   *   the mode runs an item.
   * @param {(input: CorpusItem) => Invocation} invoke Function that makes the
   *   invocation of an item.
   */
  constructor(name, description, isFor, invoke) {
    super(name, description);
    this.#isFor  = isFor;
    this.#invoke = invoke;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_invocationOf(input) {
    return this.#invoke(input);
  }

  /** @override */
  _impl_takes(input) {
    return this.#isFor(input);
  }

  //
  // Static members
  //

  /**
   * @type {number} The most bytes of a program to give as an argument. Linux
   * takes no single argument of 128 KiB.
   */
  static #MAX_ARG_BYTES = 100000;

  /** @type {string} The name of the file which holds a program. */
  static #PROGRAM_NAME = 'program.flan';

  /** @type {TextEncoder} Encoder of the programs made here. */
  static #ENCODER = new TextEncoder();

  /** @type {TextDecoder} Decoder of texts, failing on non-UTF-8. */
  static #DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  /** @type {ReadonlyArray<FlanMode>} The modes. */
  static ALL = Object.freeze([
    new FlanMode('eval', 'a program, as the argument of `--eval`',
      (input) => {
        const text = input.isProgram ? FlanMode.#textOf(input) : null;
        return (text !== null) && !text.includes('\0')
          && (input.bytes.length <= FlanMode.#MAX_ARG_BYTES);
      },
      (input) => new Invocation(
        ['--eval', '--', /** @type {string} */ (FlanMode.#textOf(input))])),
    new FlanMode('stdin', 'a program, on stdin',
      (input) => input.isProgram,
      (input) => new Invocation(['-'], input.bytes)),
    new FlanMode('file', 'a program, as a file',
      (input) => input.isProgram,
      (input) => FlanMode.#fileInvocationOf(input)),
    new FlanMode('check', 'a program, as a file, with `--check`',
      (input) => input.isProgram,
      (input) => FlanMode.#fileInvocationOf(input, ['--check'])),
    new FlanMode('project', 'a program in a file, with modules',
      (input) => input.format === CorpusItem.PROJECT_FORMAT,
      (input) => FlanMode.#projectInvocationOf(input)),
    new FlanMode('check-project',
      'a program in a file, with modules, with `--check`',
      (input) => input.format === CorpusItem.PROJECT_FORMAT,
      (input) => FlanMode.#projectInvocationOf(input, ['--check'])),
    new FlanMode('load-project',
      'a program in a file, with modules, given to a vat by its loader',
      (input) => input.format === CorpusItem.PROJECT_FORMAT,
      (input) => FlanMode.#inVatInvocationOf(input, 'load-project.flan',
        'cli/flan/flan-vatLoader/load.flan')),
    new FlanMode('make-project',
      'a program in a file, with modules, which a vat is made of by its path',
      (input) => input.format === CorpusItem.PROJECT_FORMAT,
      (input) => FlanMode.#inVatInvocationOf(input, 'make-project.flan',
        'cli/flan/flan-vatPaths/make.flan')),
    new FlanMode('data-formats',
      'a value\'s text, read and written by the data formats',
      (input) => input.isValue,
      (input) => new Invocation(['-'],
        FlanMode.#ENCODER.encode(FlanMode.#dataFormatsProgram(input))))
  ]);

  /**
   * Gets a mode by name.
   *
   * @param {string} name The name.
   * @returns {FlanMode} The mode.
   * @throws {Error} Thrown if there is none by that name.
   */
  static named(name) {
    const result = FlanMode.ALL.find((m) => m.name === name);

    if (result === undefined) {
      throw new Error(`No mode of \`flan\` named: ${name}`);
    }

    return result;
  }

  /**
   * Makes the program of the mode `data-formats`.
   *
   * @param {CorpusItem} input The item.
   * @returns {string} The program.
   */
  static #dataFormatsProgram(input) {
    const formats = new Set(['debug', 'fval1', 'fvj1', 'json', input.format]);

    const writes  = ['fval1', 'fvj1', 'json', 'debug'].flatMap((format) => [
      `attempt("${format}", fn () { ${format}.write(stdout, it) })`,
      `attempt("${format}, compact", fn () { ${format}.write(stdout, it, layout: @compact) })`
    ]);

    return [
      `import { ${[...formats].join(', ')} } from core:dataFormats`,
      'import { messageOf } from core:errors',
      'fn attempt(name, write) {',
      '  try { write() } catch (e) { stdout.printStr(`${name}: ${messageOf(e)}`) }',
      '  stdout.printStr("\\n")',
      '}',
      `const it = ${input.format}.parse(${FlanMode.#literalOf(input)})`,
      ...writes,
      ''
    ].join('\n');
  }

  /**
   * Makes the invocation of a program, as a file.
   *
   * @param {CorpusItem} input The item.
   * @param {Array<string>} [options] The options; none by default.
   * @returns {Invocation} The invocation.
   */
  static #fileInvocationOf(input, options = []) {
    return new Invocation([...options, FlanMode.#PROGRAM_NAME],
      new Uint8Array(0), new Map([[FlanMode.#PROGRAM_NAME, input.bytes]]));
  }

  /**
   * Writes the text of an item as a Flan literal: a `string`, with every
   * character but the printable ones of ASCII escaped, or for bytes which are
   * not UTF-8, a `blob`.
   *
   * @param {CorpusItem} input The item.
   * @returns {string} The literal.
   */
  static #literalOf(input) {
    const text = FlanMode.#textOf(input);

    if (text === null) {
      const digits = Array.from(input.bytes,
        (b) => b.toString(16).padStart(2, '0'));
      return `#0x[${digits.join('')}]`;
    }

    const escaped = text.replace(/[^ !#-[\]-~]/gu,
      (c) => `\\u{${/** @type {number} */ (c.codePointAt(0)).toString(16)}}`);

    return `"${escaped}"`;
  }

  /**
   * Makes the invocation of a program which runs a project in a vat, with that
   * as well as the project's files.
   *
   * @param {CorpusItem} input The item.
   * @param {string} runnerPath The path to give the program, which is one that
   *   no module's file can have.
   * @param {string} source The path of the program in the conformance cases.
   * @returns {Invocation} The invocation.
   */
  static #inVatInvocationOf(input, runnerPath, source) {
    const { args, files } = FlanMode.#projectInvocationOf(input);
    const [given]         = args;
    // One of them takes the project file, and not its directory.
    const program         = [...files.keys()].find((path) =>
      given.endsWith('/') && [`${given}project.flan`, `${given}project.fval1`]
        .includes(path)) ?? given;
    const runner          =
      CONFORMANCE_FILES.find(({ path }) => path === source);

    return new Invocation(
      [runnerPath, program], new Uint8Array(0),
      new Map([
        ...files,
        [runnerPath, FlanMode.#ENCODER.encode(runner?.text ?? '')]
      ]));
  }

  /**
   * Makes the invocation of a project's program, with the files of its modules.
   *
   * @param {CorpusItem} input The item.
   * @param {Array<string>} [options] The options; none by default.
   * @returns {Invocation} The invocation.
   */
  static #projectInvocationOf(input, options = []) {
    const files = ProjectText.filesOf(FlanMode.#textOf(input) ?? '');

    return new Invocation([...options, ...[...files.keys()].slice(0, 1)],
      new Uint8Array(0),
      new Map([...files].map(([path, text]) =>
        [path, FlanMode.#ENCODER.encode(text)])));
  }

  /**
   * Gets the text of an item.
   *
   * @param {CorpusItem} input The item.
   * @returns {?string} The text, or `null` if its bytes are not UTF-8.
   */
  static #textOf(input) {
    try {
      return FlanMode.#DECODER.decode(input.bytes);
    } catch {
      return null;
    }
  }

  static {
    Object.freeze(this);
  }
}
