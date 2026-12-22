import { Expectation } from './Expectation.js';
import { FlanMode } from './FlanMode.js';
import { Mode } from './Mode.js';
import { RewriteRule } from './RewriteRule.js';
import { RunOutcome } from './RunOutcome.js';
import { Verdict } from './Verdict.js';

/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./ItemInputs.js').ItemInputs} ItemInputs */

/**
 * The expectations of an `--expect` file: what differences between the two
 * builds are expected, each by name. The file holds two kinds of entry, in
 * any order, with blank lines and lines whose first non-blank character is
 * `#` ignored throughout:
 *
 * * A rewrite rule, on one line: `<name>: s/<pattern>/<replacement>/<flags>`
 *   (see {@link RewriteRule}), which applies to every run.
 * * An expectation block (see {@link Expectation}): a line `expect <name>`,
 *   then its `<key>: <value>` lines, each indented; the block ends at the
 *   next line that is not indented.
 *
 * A run whose outcomes differ is compared in two steps. First, the rewrite
 * rules and the rewrite blocks that apply to the run rewrite the baseline's
 * stdout and stderr, each in turn, in file order, and those of a block's
 * `rewrite both` lines the tree's as well; if that makes the two the same, and
 * the statuses are equal, the run is explained, and counts under the name of
 * each rule and block that changed something. Otherwise, the
 * first condition block, in file order, that applies to the run explains it,
 * and it counts under that block's name. Otherwise it is unexplained, and
 * classed by what still differs after the first step's rewrites. Each block's
 * conditions are tested on the outputs as the builds wrote them.
 * Runtime-neutral.
 */
export class Expectations {
  /**
   * @type {ReadonlyArray<RewriteRule|Expectation>} The rewrite rules and the
   * blocks, in file order.
   */
  #entries;

  /** @type {ReadonlyArray<Expectation>} The blocks, in order. */
  #blocks;

  /**
   * @type {ReadonlyArray<string>} The name of every entry, in file order, a
   * rule's name once however many rules have it.
   */
  #names;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<RewriteRule|Expectation>} entries The rewrite
   *   rules and the blocks, in file order.
   * @param {ReadonlyArray<string>} names The name of every entry, in order.
   */
  constructor(entries, names) {
    this.#entries = Object.freeze([...entries]);
    this.#blocks  = Object.freeze(
      entries.filter((e) => e instanceof Expectation));
    this.#names   = Object.freeze([...names]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<Expectation>} The blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /**
   * @returns {ReadonlyArray<string>} The name of every entry, in file order,
   * each once.
   */
  get names() {
    return this.#names;
  }

  /**
   * Compares the outcomes of one run; see the class comment.
   *
   * @param {ItemInputs} pair The run's inputs.
   * @param {BaseMode} mode The run's mode.
   * @param {RunOutcome} baseline The baseline's outcome.
   * @param {RunOutcome} tree The tree's outcome.
   * @returns {Verdict} The verdict.
   */
  compare(pair, mode, baseline, tree) {
    if (baseline.equals(tree)) {
      return Verdict.IDENTICAL;
    }

    const changedBy     = new Set();
    let   rewritten     = baseline;
    let   treeRewritten = tree;

    for (const entry of this.#entries) {
      /** @type {ReadonlyArray<RewriteRule>} */
      let rules;
      /** @type {ReadonlyArray<RewriteRule>} */
      let treeRules = [];

      if (entry instanceof RewriteRule) {
        rules = [entry];
      } else if ((entry.rewrites.length !== 0)
          && entry.appliesTo(pair, mode, baseline, tree)) {
        rules     = entry.rewrites;
        treeRules = entry.treeRewrites;
      } else {
        continue;
      }

      const next     = Expectations.#rewrite(rules, rewritten);
      const treeNext = Expectations.#rewrite(treeRules, treeRewritten);

      if (!next.equals(rewritten) || !treeNext.equals(treeRewritten)) {
        changedBy.add(entry.name);
        rewritten     = next;
        treeRewritten = treeNext;
      }
    }

    if (rewritten.equals(treeRewritten)) {
      return new Verdict('explained', [...changedBy].join(' + '));
    }

    for (const block of this.#blocks) {
      if ((block.rewrites.length === 0)
          && block.appliesTo(pair, mode, baseline, tree)) {
        return new Verdict('explained', block.name);
      }
    }

    return new Verdict('unexplained',
      Verdict.classOf(rewritten, treeRewritten));
  }

  //
  // Static members
  //

  /** @type {Expectations} No expectations. */
  static NONE = new Expectations([], []);

  /** @type {RegExp} Matcher for a block's header line. */
  static #HEADER_REGEX = /^expect\s+(\S.*)$/;

  /** @type {RegExp} Matcher for a block's `<key>: <value>` line. */
  static #ENTRY_REGEX = /^([a-z][a-z ]*[a-z])\s*:\s*(.*)$/;

  /**
   * Parses a file of expectations.
   *
   * @param {string} text The file's text.
   * @param {string} path The file's path, for errors.
   * @returns {Expectations} The expectations.
   * @throws {Error} Thrown for a line that is not well-formed, naming the
   *   file and the line.
   */
  static parse(text, path) {
    return new Expectations.#Parser(text, path).parse();
  }

  /**
   * Tells whether a name is that of a mode: a standard mode of either tool, or
   * a program's, `program-<n>`.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` iff it is.
   */
  static #isMode(name) {
    return [...Mode.ALL, ...FlanMode.ALL].some((m) => m.name === name)
      || /^program-[1-9][0-9]*$/.test(name);
  }

  /**
   * Gets the message of a thrown value.
   *
   * @param {*} thrown The thrown value.
   * @returns {string} Its message, or the value as a string if it is not an
   *   `Error`.
   */
  static #messageOf(thrown) {
    return (thrown instanceof Error) ? thrown.message : String(thrown);
  }

  /**
   * Rewrites what a run wrote.
   *
   * @param {ReadonlyArray<RewriteRule>} rules The rules.
   * @param {RunOutcome} outcome What the run produced.
   * @returns {RunOutcome} That, with its stdout and stderr rewritten.
   */
  static #rewrite(rules, outcome) {
    return new RunOutcome(outcome.status,
      RewriteRule.applyAll(rules, outcome.stdout),
      RewriteRule.applyAll(rules, outcome.stderr));
  }

  /** The parsing state for one file. */
  static #Parser = class Parser {
    /** @type {string} The file's path, for errors. */
    #path;

    /** @type {Array<string>} The file's lines. */
    #lines;

    /** @type {Array<RewriteRule|Expectation>} The entries so far. */
    #entries = [];

    /** @type {Array<string>} The names so far, each once. */
    #names = [];

    /** @type {?string} The name of the open block, or `null` if none. */
    #blockName = null;

    /** @type {number} The line of the open block's header. */
    #blockLine = 0;

    /**
     * @type {Array<{ line: number, key: string, value: string }>} The open
     * block's lines.
     */
    #blockLines = [];

    /**
     * Constructs an instance.
     *
     * @param {string} text The file's text.
     * @param {string} path The file's path, for errors.
     */
    constructor(text, path) {
      this.#path  = path;
      this.#lines = text.split(/\r\n|\r|\n/);
    }

    /**
     * Parses the file.
     *
     * @returns {Expectations} The expectations.
     */
    parse() {
      for (let i = 0; i < this.#lines.length; i++) {
        this.#parseLine(this.#lines[i], i + 1);
      }

      this.#closeBlock();
      return new Expectations(this.#entries, this.#names);
    }

    /**
     * Adds an entry's name, checking that a block's name is its own.
     *
     * @param {string} name The name.
     * @param {number} at The line.
     * @param {boolean} isBlock Whether the entry is a block.
     */
    #addName(name, at, isBlock) {
      if (!this.#names.includes(name)) {
        this.#names.push(name);
        return;
      }

      const ofBlock = (this.#blockName === name) || this.#entries.some(
        (e) => (e instanceof Expectation) && (e.name === name));

      if (isBlock || ofBlock) {
        throw this.#error(at, `The name \`${name}\` is given to two entries, one of them a block.`);
      }
    }

    /** Ends the open block, if any, adding it to the entries. */
    #closeBlock() {
      if (this.#blockName === null) {
        return;
      }

      try {
        this.#entries.push(Expectation.parse(this.#blockName, this.#blockLine,
          this.#blockLines, Expectations.#isMode));
      } catch (e) {
        throw new Error(`${this.#path}:${Expectations.#messageOf(e)}`);
      }

      this.#blockName  = null;
      this.#blockLines = [];
    }

    /**
     * Makes an error naming the file and a line.
     *
     * @param {number} at The line.
     * @param {string} message The message.
     * @returns {Error} The error.
     */
    #error(at, message) {
      return new Error(`${this.#path}:${at}: ${message}`);
    }

    /**
     * Parses one line.
     *
     * @param {string} raw The line.
     * @param {number} at Its number, from 1.
     */
    #parseLine(raw, at) {
      const line = raw.trim();

      if ((line === '') || line.startsWith('#')) {
        return;
      }

      if (/^\s/.test(raw) && (this.#blockName !== null)) {
        const entry = Expectations.#ENTRY_REGEX.exec(line);

        if (entry === null) {
          throw this.#error(at, `Expected \`<key>: <value>\`: ${line}`);
        }

        this.#blockLines.push({ line: at, key: entry[1], value: entry[2] });
        return;
      }

      this.#closeBlock();

      const header = Expectations.#HEADER_REGEX.exec(line);

      if (header !== null) {
        const name = header[1].trim();
        this.#addName(name, at, true);
        this.#blockName = name;
        this.#blockLine = at;
        return;
      }

      let rule;

      try {
        rule = RewriteRule.parseLine(line);
      } catch (e) {
        throw this.#error(at, Expectations.#messageOf(e));
      }

      this.#addName(rule.name, at, false);
      this.#entries.push(rule);
    }

    static {
      Object.freeze(this);
    }
  };

  static {
    Object.freeze(this);
  }
}
