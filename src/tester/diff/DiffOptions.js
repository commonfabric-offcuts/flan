import { CorpusItem } from './CorpusItem.js';
import { Generators } from './Generators.js';

/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */

/**
 * The arguments of the diff tool's runner (`run-diff.js`), parsed and
 * checked: the tree directory, then options, each in the long form
 * `--<name>=<value>`; `scripts/dev-diff --help` states what each does.
 * Runtime-neutral: it checks the form of the arguments, not the files they
 * name.
 */
export class DiffOptions {
  /** @type {?string} The tool to compare, or `null` for the default. */
  #tool = null;

  /** @type {?string} The tree given as the first argument. */
  #treeDir = null;

  /** @type {?string} The baseline build. */
  #baseline = null;

  /** @type {?string} The build under test, or `null` for the tree. */
  #tree = null;

  /** @type {?string} The conformance directory of the corpus, or `null`. */
  #corpusFrom = null;

  /** @type {?string} The directory of corpus files, or `null`. */
  #corpus = null;

  /** @type {?string} The format to read every corpus file in, or `null`. */
  #readFormat = null;

  /** @type {Array<string>} The names of the generators to run. */
  #generate = [];

  /** @type {number} The generators' seed. */
  #seed = 1;

  /** @type {number} How many seeded items each generator makes. */
  #count = 20;

  /** @type {?Array<string>} The names of the modes to run, or `null`. */
  #only = null;

  /** @type {Array<string>} The programs given one by one. */
  #programs = [];

  /** @type {?string} The file of programs, or `null`. */
  #programsFile = null;

  /** @type {?string} The file of rules explaining differences, or `null`. */
  #expect = null;

  /** @type {?string} The format items reach both builds in, or `null`. */
  #via = null;

  /** @type {?string} The file of rules for the baseline's input, or `null`. */
  #mapBaseline = null;

  /** @type {?string} The file of rules for the tree's input, or `null`. */
  #mapTree = null;

  /** @type {number} How many differences of each class to show. */
  #show = 3;

  /** @type {number} How many kinds of difference to find a small input for. */
  #minimize = 0;

  /** @type {?string} The directory to write differences into, or `null`. */
  #out = null;

  /** @type {?number} How many runs of a build at once, or `null`. */
  #jobs = null;

  /**
   * Constructs an instance, parsing the arguments.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @throws {Error} Thrown for a usage error, with a message stating it.
   */
  constructor(args) {
    for (const arg of args) {
      const match = /^--([a-z-]+)=(.*)$/s.exec(arg);

      if (match !== null) {
        this.#set(match[1], match[2]);
      } else if (arg.startsWith('-') || (this.#treeDir !== null)) {
        throw new Error(`Unknown option: ${arg}`);
      } else {
        this.#treeDir = arg;
      }
    }

    if (this.#treeDir === null) {
      throw new Error('No tree directory given.');
    } else if (this.#baseline === null) {
      throw new Error('`--baseline=<build>` is required.');
    } else if ((this.#via !== null)
        && ((this.#mapBaseline !== null) || (this.#mapTree !== null))) {
      throw new Error('`--via` and `--map` cannot both be given.');
    } else if ((this.#readFormat !== null) && (this.#corpus === null)) {
      throw new Error('`--read-format` applies to `--corpus`, which is not given.');
    }

    const generators = Generators.forTool(this.tool).map((g) => g.name);

    for (const name of this.#generate) {
      if (!generators.includes(name) && (name !== 'all')) {
        throw new Error(`\`--generate=${name}\` makes programs, which are for \`--tool=flan\`.`);
      }
    }

    if (this.#generate.includes('all')) {
      this.#generate = generators;
    }

    if ((this.tool === 'flan') && (this.#via !== null)) {
      throw new Error('`--via` is for `--tool=fvi`.');
    }

    Object.freeze(this.#generate);
    Object.freeze(this.#programs);
    Object.freeze(this.#only);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The baseline build. */
  get baseline() {
    // The constructor has checked that it was given.
    return /** @type {string} */ (this.#baseline);
  }

  /** @returns {?string} The directory of corpus files, or `null`. */
  get corpus() {
    return this.#corpus;
  }

  /**
   * @returns {?string} The conformance directory of the corpus, or `null`
   * (for none given, or `none`).
   */
  get corpusFrom() {
    return (this.#corpusFrom === 'none') ? null : this.#corpusFrom;
  }

  /** @returns {number} How many seeded items each generator makes. */
  get count() {
    return this.#count;
  }

  /** @returns {?string} The file of rules explaining differences, or `null`. */
  get expect() {
    return this.#expect;
  }

  /** @returns {ReadonlyArray<string>} The names of the generators to run. */
  get generate() {
    return this.#generate;
  }

  /** @returns {?number} How many runs of a build at once, or `null`. */
  get jobs() {
    return this.#jobs;
  }

  /**
   * @returns {?string} The file of rules for the baseline's input, or
   * `null`.
   */
  get mapBaseline() {
    return this.#mapBaseline;
  }

  /** @returns {?string} The file of rules for the tree's input, or `null`. */
  get mapTree() {
    return this.#mapTree;
  }

  /** @returns {?ReadonlyArray<string>} The modes to run, or `null` for all. */
  get only() {
    return this.#only;
  }

  /**
   * @returns {number} How many kinds of unexplained difference to find a small
   * input for.
   */
  get minimize() {
    return this.#minimize;
  }

  /** @returns {?string} The directory to write differences into, or `null`. */
  get out() {
    return this.#out;
  }

  /** @returns {ReadonlyArray<string>} The programs given one by one. */
  get programs() {
    return this.#programs;
  }

  /** @returns {?string} The file of programs, or `null`. */
  get programsFile() {
    return this.#programsFile;
  }

  /** @returns {?string} The format to read every corpus file in, or `null`. */
  get readFormat() {
    return this.#readFormat;
  }

  /** @returns {number} The generators' seed. */
  get seed() {
    return this.#seed;
  }

  /** @returns {number} How many differences of each class to show. */
  get show() {
    return this.#show;
  }

  /** @returns {string} The tool to compare, `fvi` or `flan`. */
  get tool() {
    return this.#tool ?? 'fvi';
  }

  /** @returns {string} The build under test. */
  get tree() {
    return this.#tree ?? this.treeDir;
  }

  /** @returns {string} The tree given as the first argument. */
  get treeDir() {
    // The constructor has checked that it was given.
    return /** @type {string} */ (this.#treeDir);
  }

  /** @returns {?string} The format items reach both builds in, or `null`. */
  get via() {
    return this.#via;
  }

  /**
   * Gets the modes to run: those `--only` names, in the order given, or all
   * of them.
   *
   * @param {ReadonlyArray<BaseMode>} modes The modes there are.
   * @returns {Array<BaseMode>} The modes to run.
   * @throws {Error} Thrown for a name of no mode.
   */
  modesFrom(modes) {
    if (this.#only === null) {
      return [...modes];
    }

    return this.#only.map((name) => {
      const mode = modes.find((m) => m.name === name);

      if (mode === undefined) {
        throw new Error(`Unknown mode for \`--only\`: ${name}`);
      }

      return mode;
    });
  }

  /**
   * Sets one option.
   *
   * @param {string} name The option's name.
   * @param {string} value Its value.
   * @throws {Error} Thrown for a usage error.
   */
  #set(name, value) {
    const once = (current) => {
      if (current !== null) {
        throw new Error(`\`--${name}\` given twice.`);
      }
      return DiffOptions.#nonEmpty(name, value);
    };

    switch (name) {
      case 'baseline': {
        this.#baseline = once(this.#baseline);
        break;
      }

      case 'tool': {
        this.#tool =
          DiffOptions.#oneOf(name, once(this.#tool), ['fvi', 'flan']);
        break;
      }

      case 'tree': {
        this.#tree = once(this.#tree);
        break;
      }

      case 'corpus': {
        this.#corpus = once(this.#corpus);
        break;
      }

      case 'corpus-from': {
        this.#corpusFrom = once(this.#corpusFrom);
        break;
      }

      case 'expect': {
        this.#expect = once(this.#expect);
        break;
      }

      case 'out': {
        this.#out = once(this.#out);
        break;
      }

      case 'programs': {
        this.#programsFile = once(this.#programsFile);
        break;
      }

      case 'read-format': {
        this.#readFormat =
          DiffOptions.#oneOf(name, once(this.#readFormat), CorpusItem.FORMATS);
        break;
      }

      case 'via': {
        this.#via = DiffOptions.#oneOf(name, once(this.#via), ['fvj1', 'fval1']);
        break;
      }

      case 'map': {
        const [, side, path] = /^(baseline|tree):(.+)$/s.exec(value) ?? [];

        if (side === 'baseline') {
          once(this.#mapBaseline);
          this.#mapBaseline = path;
        } else if (side === 'tree') {
          once(this.#mapTree);
          this.#mapTree = path;
        } else {
          throw new Error('`--map` takes `baseline:<file>` or `tree:<file>`.');
        }

        break;
      }

      case 'generate': {
        const all = [...Generators.ALL.map((g) => g.name), 'all'];

        for (const n of value.split(',')) {
          DiffOptions.#oneOf(name, n, all);

          if (!this.#generate.includes(n)) {
            this.#generate.push(n);
          }
        }

        break;
      }

      case 'only': {
        once(this.#only);
        this.#only = value.split(',').map((n) => DiffOptions.#nonEmpty(name, n));
        break;
      }

      case 'program': {
        this.#programs.push(DiffOptions.#nonEmpty(name, value));
        break;
      }

      case 'seed': {
        this.#seed = DiffOptions.#wholeNumber(name, value, 0);
        break;
      }

      case 'count': {
        this.#count = DiffOptions.#wholeNumber(name, value, 0);
        break;
      }

      case 'minimize': {
        this.#minimize = DiffOptions.#wholeNumber(name, value, 0);
        break;
      }

      case 'jobs': {
        this.#jobs = DiffOptions.#wholeNumber(name, value, 1);
        break;
      }

      case 'show': {
        this.#show = (value === 'all')
          ? Infinity
          : DiffOptions.#wholeNumber(name, value, 0);
        break;
      }

      default: {
        throw new Error(`Unknown option: --${name}`);
      }
    }
  }

  //
  // Static members
  //

  /**
   * Gets the programs of a programs file: blocks of lines separated by blank
   * lines, each block one program (a top-level program, in which a line break
   * ends an expression), with lines whose first non-blank character is `#`
   * left out.
   *
   * @param {string} text The file's text.
   * @returns {Array<string>} The programs.
   */
  static programsOf(text) {
    const result = [];
    let   block  = [];

    for (const line of [...text.split(/\r\n|\r|\n/), '']) {
      if (line.trim() === '') {
        if (block.length !== 0) {
          result.push(block.join('\n'));
          block = [];
        }
      } else if (!line.trim().startsWith('#')) {
        block.push(line);
      }
    }

    return result;
  }

  /**
   * Gets a whole number.
   *
   * @param {string} name The option's name.
   * @param {string} value Its value.
   * @param {number} least The least allowed.
   * @returns {number} The number.
   * @throws {Error} Thrown if the value is not a whole number of at least
   *   `least`.
   */
  static #wholeNumber(name, value, least) {
    const n = /^[0-9]+$/.test(value) ? Number(value) : NaN;

    if (!Number.isSafeInteger(n) || (n < least)) {
      throw new Error(`\`--${name}\` takes a whole number of at least ${least}: ${value}`);
    }

    return n;
  }

  /**
   * Checks that a value is not empty.
   *
   * @param {string} name The option's name.
   * @param {string} value Its value.
   * @returns {string} The value.
   * @throws {Error} Thrown if it is empty.
   */
  static #nonEmpty(name, value) {
    if (value === '') {
      throw new Error(`\`--${name}\` takes a value.`);
    }

    return value;
  }

  /**
   * Checks that a value is one of a list.
   *
   * @param {string} name The option's name.
   * @param {string} value Its value.
   * @param {ReadonlyArray<string>} allowed The list.
   * @returns {string} The value.
   * @throws {Error} Thrown if it is not one of them.
   */
  static #oneOf(name, value, allowed) {
    if (!allowed.includes(value)) {
      throw new Error(`\`--${name}\` takes one of ${allowed.join(', ')}: ${value}`);
    }

    return value;
  }

  static {
    Object.freeze(this);
  }
}
