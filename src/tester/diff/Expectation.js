import { RewriteRule } from './RewriteRule.js';

/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./ItemInputs.js').ItemInputs} ItemInputs */
/** @typedef {import('./RunOutcome.js').RunOutcome} RunOutcome */

/**
 * One expectation block of an `--expect` file (see `Expectations` for the
 * file and how its entries are counted): a named statement that, for the
 * runs in its scope, the two builds may differ in a stated way. A run is in
 * its scope when its mode is one of the block's `modes`, its input matches
 * the block's `input` patterns, and its item's source matches the block's
 * `source` pattern, each that the block has. The block applies to a run in
 * its scope when the outcomes meet every condition it states:
 *
 * * `status`: how the statuses compare, success being status 0 and failure
 *   any other. `same` (the default): equal statuses. `both fail`: both
 *   failures. `failure to success`, `success to failure`: the change stated,
 *   from the baseline to the tree. `changed`: either of those. `any`: no
 *   condition.
 * * `stdout`, `stderr`, and each with `baseline ` or `tree ` before it: a
 *   pattern the output must match, on both sides or on the one named, as the
 *   build wrote it.
 *
 * A block with `rewrite` or `rewrite both` lines is a rewrite block: where it
 * applies, its rewrites take part in rewriting the baseline's stdout and
 * stderr, those of `rewrite both` the tree's as well, and the run is explained
 * if that makes them the same. `rewrite both` is for what neither build is
 * right about, such as a number which each chooses. Its status is `same`. A
 * block without them is a condition block: it explains every run it applies to,
 * its outputs differing in any way the patterns allow.
 *
 * Runtime-neutral.
 */
export class Expectation {
  /** @type {string} The name. */
  #name;

  /** @type {number} The line of its header, from 1. */
  #line;

  /** @type {?Set<string>} The modes of its scope, or `null` for all. */
  #modes;

  /**
   * @type {ReadonlyMap<string, RegExp>} The patterns, by key: `input`,
   * `baseline input`, `tree input`, `source`, `stdout`, `stderr`, `baseline
   * stdout`, and so on.
   */
  #patterns;

  /** @type {string} The condition on the statuses. */
  #status;

  /**
   * @type {ReadonlyArray<RewriteRule>} The rewrites of the baseline's output,
   * for a rewrite block.
   */
  #rewrites;

  /**
   * @type {ReadonlyArray<RewriteRule>} The rewrites of the tree's output, for a
   * rewrite block.
   */
  #treeRewrites;

  /**
   * @type {WeakMap<ItemInputs, boolean>} Whether each item's inputs are in
   * scope, as found the first time it is asked, since one item is asked about
   * once per mode.
   */
  #inputInScope = new WeakMap();

  /**
   * Constructs an instance. Use {@link Expectation.parse}.
   *
   * @param {object} parts The parts.
   * @param {string} parts.name The name.
   * @param {number} parts.line The line of its header.
   * @param {?Set<string>} parts.modes The modes, or `null` for all.
   * @param {ReadonlyMap<string, RegExp>} parts.patterns The patterns, by key.
   * @param {string} parts.status The condition on the statuses.
   * @param {ReadonlyArray<RewriteRule>} parts.rewrites The rewrites of the
   *   baseline's output.
   * @param {ReadonlyArray<RewriteRule>} parts.treeRewrites The rewrites of the
   *   tree's output.
   */
  constructor({
    name, line, modes, patterns, status, rewrites, treeRewrites
  }) {
    this.#name         = name;
    this.#line         = line;
    this.#modes        = modes;
    this.#patterns     = patterns;
    this.#status       = status;
    this.#rewrites     = Object.freeze([...rewrites]);
    this.#treeRewrites = Object.freeze([...treeRewrites]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The line of its header, from 1. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {ReadonlyArray<RewriteRule>} The rewrites of the baseline's
   * output, which a rewrite block has.
   */
  get rewrites() {
    return this.#rewrites;
  }

  /**
   * @returns {ReadonlyArray<RewriteRule>} The rewrites of the tree's output, if
   * any.
   */
  get treeRewrites() {
    return this.#treeRewrites;
  }

  /**
   * Indicates whether this block applies to a run: whether the run is in its
   * scope and the outcomes meet its conditions.
   *
   * @param {ItemInputs} pair The run's inputs.
   * @param {BaseMode} mode The run's mode.
   * @param {RunOutcome} baseline The baseline's outcome.
   * @param {RunOutcome} tree The tree's outcome.
   * @returns {boolean} `true` iff it does.
   */
  appliesTo(pair, mode, baseline, tree) {
    return this.inScope(pair, mode)
      && this.#statusHolds(baseline.status, tree.status)
      && this.#matches('stdout', baseline.stdout, tree.stdout)
      && this.#matches('stderr', baseline.stderr, tree.stderr);
  }

  /**
   * Indicates whether a run is in this expectation's scope.
   *
   * @param {ItemInputs} pair The run's inputs.
   * @param {BaseMode} mode The run's mode.
   * @returns {boolean} `true` iff it is.
   */
  inScope(pair, mode) {
    if ((this.#modes !== null) && !this.#modes.has(mode.name)) {
      return false;
    }

    let result = this.#inputInScope.get(pair);

    if (result === undefined) {
      result = this.#inputsMatch(pair);
      this.#inputInScope.set(pair, result);
    }

    return result;
  }

  /**
   * Indicates whether an item's inputs and source match the patterns of the
   * scope.
   *
   * @param {ItemInputs} pair The inputs.
   * @returns {boolean} `true` iff they do.
   */
  #inputsMatch(pair) {
    const test   = (key, text) => this.#test(key, text);
    const either = this.#patterns.get('input');
    const base   = Expectation.#textOf(pair.baseline);
    const tree   = Expectation.#textOf(pair.tree);

    return test('source', pair.item.source)
      && ((either === undefined) || either.test(base) || either.test(tree))
      && test('baseline input', base)
      && test('tree input', tree);
  }

  /**
   * Indicates whether outputs meet the patterns of a stream.
   *
   * @param {string} stream `stdout` or `stderr`.
   * @param {string} baseline The baseline's output.
   * @param {string} tree The tree's output.
   * @returns {boolean} `true` iff they do.
   */
  #matches(stream, baseline, tree) {
    const test = (key, text) => this.#test(key, text);

    return test(stream, baseline) && test(stream, tree)
      && test(`baseline ${stream}`, baseline) && test(`tree ${stream}`, tree);
  }

  /**
   * Indicates whether statuses meet the condition on them.
   *
   * @param {number} baseline The baseline's status.
   * @param {number} tree The tree's status.
   * @returns {boolean} `true` iff they do.
   */
  #statusHolds(baseline, tree) {
    const fromOk = baseline === 0;
    const toOk   = tree === 0;

    switch (this.#status) {
      case 'same':               return baseline === tree;
      case 'both fail':          return !fromOk && !toOk;
      case 'failure to success': return !fromOk && toOk;
      case 'success to failure': return fromOk && !toOk;
      case 'changed':            return fromOk !== toOk;
      default:                   return true;
    }
  }

  /**
   * Indicates whether a text matches the pattern of a key, if there is one.
   *
   * @param {string} key The key.
   * @param {string} text The text.
   * @returns {boolean} `true` iff there is no such pattern, or the text
   *   matches it.
   */
  #test(key, text) {
    const pattern = this.#patterns.get(key);
    return (pattern === undefined) || pattern.test(text);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The conditions on the statuses. */
  static STATUSES = Object.freeze([
    'same', 'both fail', 'failure to success', 'success to failure',
    'changed', 'any'
  ]);

  /** @type {ReadonlyArray<string>} The keys whose values are patterns. */
  static #PATTERN_KEYS = Object.freeze([
    'input', 'baseline input', 'tree input', 'source',
    'stdout', 'stderr', 'baseline stdout', 'baseline stderr',
    'tree stdout', 'tree stderr'
  ]);

  /** @type {TextDecoder} Decoder of inputs, for matching. */
  static #DECODER = new TextDecoder();

  /**
   * @type {WeakMap<CorpusItem, string>} The text of each input, decoded once
   * for every expectation that matches it.
   */
  static #TEXTS = new WeakMap();

  /**
   * Parses an expectation from the `key: value` lines of its block.
   *
   * @param {string} name The name.
   * @param {number} line The line of its header, from 1.
   * @param {ReadonlyArray<{ line: number, key: string, value: string }>}
   *   entries The block's lines, each with its line number.
   * @param {(name: string) => boolean} isMode Tells whether a name is a mode.
   * @returns {Expectation} The expectation.
   * @throws {Error} Thrown for a block that is not well-formed, with a
   *   message that begins with the line number and `: `.
   */
  static parse(name, line, entries, isMode) {
    const patterns     = new Map();
    const rewrites     = [];
    const treeRewrites = [];
    let   modes        = null;
    let   modesGiven   = false;
    let   status       = null;

    for (const entry of entries) {
      const { key, value } = entry;

      try {
        if (Expectation.#PATTERN_KEYS.includes(key)) {
          if (patterns.has(key)) {
            throw new Error(`\`${key}\` given twice.`);
          }
          patterns.set(key, RewriteRule.parsePattern(value));
        } else if (key === 'rewrite') {
          rewrites.push(RewriteRule.parseSubstitution(name, value));
        } else if (key === 'rewrite both') {
          const rule = RewriteRule.parseSubstitution(name, value);
          rewrites.push(rule);
          treeRewrites.push(rule);
        } else if (key === 'modes') {
          if (modesGiven) {
            throw new Error('`modes` given twice.');
          }
          modes      = Expectation.#modesOf(value, isMode);
          modesGiven = true;
        } else if (key === 'status') {
          if (status !== null) {
            throw new Error('`status` given twice.');
          } else if (!Expectation.STATUSES.includes(value)) {
            throw new Error(`\`status\` takes one of ${Expectation.STATUSES.join(', ')}: ${value}`);
          }
          status = value;
        } else {
          throw new Error(`Unknown key: ${key}`);
        }
      } catch (e) {
        throw new Error(`${entry.line}: ${(e instanceof Error) ? e.message : e}`);
      }
    }

    status ??= 'same';

    if ((rewrites.length !== 0) && (status !== 'same')) {
      throw new Error(`${line}: A block with \`rewrite\` has \`status: same\`.`);
    }

    return new Expectation({
      name, line, modes, patterns, status, rewrites, treeRewrites
    });
  }

  /**
   * Parses the value of `modes`: `all`, or mode names separated by commas.
   *
   * @param {string} value The value.
   * @param {(name: string) => boolean} isMode Tells whether a name is a mode.
   * @returns {?Set<string>} The modes, or `null` for all.
   * @throws {Error} Thrown for a name of no mode.
   */
  static #modesOf(value, isMode) {
    if (value === 'all') {
      return null;
    }

    const names = value.split(',').map((n) => n.trim());

    for (const n of names) {
      if (!isMode(n)) {
        throw new Error(`Not a mode: \`${n}\``);
      }
    }

    return Object.freeze(new Set(names));
  }

  /**
   * Gets the text of an input, decoded as UTF-8 (a byte that is not UTF-8
   * becoming `U+FFFD`).
   *
   * @param {CorpusItem} input The input.
   * @returns {string} The text.
   */
  static #textOf(input) {
    let result = Expectation.#TEXTS.get(input);

    if (result === undefined) {
      result = Expectation.#DECODER.decode(input.bytes);
      Expectation.#TEXTS.set(input, result);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
