import { Expectations } from './Expectations.js';

/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./Difference.js').Difference} Difference */
/** @typedef {import('./ItemInputs.js').ItemInputs} ItemInputs */
/** @typedef {import('./RunOutcome.js').RunOutcome} RunOutcome */
/** @typedef {import('./Verdict.js').Verdict} Verdict */

/**
 * The tally of a diff run, and its report: how many runs (corpus item and
 * mode) were identical; how many were explained, and by which expectations
 * (a run that several rewrite rules explain together counting under each),
 * with, for each expectation block, how many runs in its scope were
 * identical anyway, and each expectation that explained nothing marked
 * unused; and the unexplained differences by class, with each class's count
 * by mode; then, for each class, the first few differences in full.
 * Runtime-neutral: it makes lines of text, and the caller prints them.
 */
export class DiffReport {
  /** @type {Expectations} The expectations. */
  #expectations;

  /** @type {number} How many runs were compared. */
  #runs = 0;

  /** @type {number} How many were identical. */
  #identical = 0;

  /** @type {number} How many were explained. */
  #explained = 0;

  /**
   * @type {Map<string, number>} How many runs each expectation explained, by
   * name.
   */
  #explainedBy = new Map();

  /**
   * @type {Map<string, number>} How many identical runs were in the scope of
   * each expectation block, by name.
   */
  #identicalInScope = new Map();

  /**
   * @type {Map<string, Array<Difference>>} The unexplained differences, by
   * class, in the order found.
   */
  #unexplained = new Map();

  /**
   * Constructs an instance.
   *
   * @param {Expectations} [expectations] The expectations.
   */
  constructor(expectations = Expectations.NONE) {
    this.#expectations = expectations;
  }

  //
  // Instance members
  //

  /** @returns {Array<Difference>} Every unexplained difference, by class. */
  get differences() {
    return [...this.#unexplained.values()].flat();
  }

  /** @returns {number} How many runs were explained by expectations. */
  get explainedCount() {
    return this.#explained;
  }

  /** @returns {number} How many runs were identical. */
  get identicalCount() {
    return this.#identical;
  }

  /** @returns {number} How many runs were compared. */
  get runCount() {
    return this.#runs;
  }

  /**
   * @returns {Array<string>} The names of the expectations that explained
   * nothing, in file order.
   */
  get unused() {
    return this.#expectations.names.filter((n) => !this.#explainedBy.has(n));
  }

  /**
   * @returns {number} How many runs differed in a way no expectation
   * explains.
   */
  get unexplainedCount() {
    return this.#runs - this.#identical - this.explainedCount;
  }

  /**
   * Makes the lines of the report: the counts, then the unexplained
   * differences in full, up to a number of each class.
   *
   * @param {number} show How many of each class to show in full
   *   (`Infinity` for all).
   * @returns {Array<string>} The lines.
   */
  lines(show) {
    const count  = (n) => String(n).padStart(8);
    const result = [
      `runs compared:  ${count(this.#runs)}`,
      `identical:      ${count(this.#identical)}`,
      `explained:      ${count(this.explainedCount)}`
    ];

    const blocks = new Set(this.#expectations.blocks.map((b) => b.name));
    const others = this.#sorted(this.#explainedBy, (x) => x)
      .map(([name]) => name)
      .filter((name) => !this.#expectations.names.includes(name));

    for (const name of [...this.#expectations.names, ...others]) {
      const notes = [];

      if (blocks.has(name)) {
        notes.push(`in scope and identical: ${this.#identicalInScope.get(name) ?? 0}`);
      }

      if (!this.#explainedBy.has(name)) {
        notes.push('unused');
      }

      const suffix = (notes.length === 0) ? '' : `  (${notes.join('; ')})`;
      result.push(`  ${count(this.#explainedBy.get(name) ?? 0)}  ${name}${suffix}`);
    }

    const unused = this.unused;

    if (unused.length !== 0) {
      result.push(`unused:         ${count(unused.length)}  ${unused.join(', ')}`);
    }

    result.push(`unexplained:    ${count(this.unexplainedCount)}`);

    const classes = this.#sorted(this.#unexplained, (x) => x.length);

    for (const [label, list] of classes) {
      const byMode = new Map();

      for (const d of list) {
        byMode.set(d.mode.name, (byMode.get(d.mode.name) ?? 0) + 1);
      }

      const modes = [...byMode].map(([m, n]) => `${m} ${n}`).join(', ');
      result.push(`  ${count(list.length)}  ${label}  (${modes})`);
    }

    for (const [label, list] of classes) {
      const shown = Math.min(show, list.length);

      if (shown === 0) {
        continue;
      }

      result.push('', `== ${label} (${list.length})`);

      for (let i = 0; i < shown; i++) {
        result.push('',
          ...DiffReport.linesOfDifference(list[i], i + 1, list.length));
      }

      if (shown < list.length) {
        result.push('',
          `(${list.length - shown} more of this class not shown)`);
      }
    }

    return result;
  }

  /**
   * Gets how many unexplained differences {@link #lines} shows in full.
   *
   * @param {number} show How many of each class it shows.
   * @returns {number} How many it shows in all.
   */
  shownCount(show) {
    let result = 0;

    for (const list of this.#unexplained.values()) {
      result += Math.min(show, list.length);
    }

    return result;
  }

  /**
   * Adds the verdict of one run.
   *
   * @param {Verdict} verdict The verdict.
   * @param {?Difference} difference The difference, for an unexplained one;
   *   otherwise `null`.
   * @param {?ItemInputs} [pair] The run's inputs, for counting the identical
   *   runs in each expectation block's scope; or `null`, to count none.
   * @param {?BaseMode} [mode] The run's mode, likewise.
   */
  record(verdict, difference, pair = null, mode = null) {
    this.#runs++;

    switch (verdict.kind) {
      case 'identical': {
        this.#identical++;

        if ((pair !== null) && (mode !== null)) {
          for (const block of this.#expectations.blocks) {
            if (block.inScope(pair, mode)) {
              this.#identicalInScope.set(block.name,
                (this.#identicalInScope.get(block.name) ?? 0) + 1);
            }
          }
        }

        break;
      }

      case 'explained': {
        this.#explained++;

        for (const name of verdict.label.split(' + ')) {
          this.#explainedBy.set(name, (this.#explainedBy.get(name) ?? 0) + 1);
        }

        break;
      }

      default: {
        if (difference === null) {
          throw new Error('An unexplained difference needs its details.');
        }

        const list = this.#unexplained.get(verdict.label) ?? [];
        list.push(difference);
        this.#unexplained.set(verdict.label, list);
        break;
      }
    }
  }

  /**
   * Gets a map's entries, largest first, by a measure of the value.
   *
   * @template V
   * @param {Map<string, V>} map The map.
   * @param {(value: V) => number} measure The measure.
   * @returns {Array<[string, V]>} The entries.
   */
  #sorted(map, measure) {
    return [...map].sort(
      (a, b) => (measure(b[1]) - measure(a[1])) || a[0].localeCompare(b[0]));
  }

  //
  // Static members
  //

  /**
   * @type {number} How many characters of a text to show, beyond which the
   * rest is counted and left out.
   */
  static #SHOW_LIMIT = 2000;

  /** @type {TextDecoder} Decoder of inputs, for showing. */
  static #DECODER = new TextDecoder();

  /**
   * Makes the lines that show one difference in full: where its input came
   * from, the mode, the input (and what each build read, where that is not
   * the input, after `--via` or `--map`), and each
   * build's arguments (where they differ) and outcome.
   *
   * @param {Difference} difference The difference.
   * @param {number} number Its number within its class, from 1.
   * @param {number} total How many its class has.
   * @returns {Array<string>} The lines.
   */
  static linesOfDifference(difference, number, total) {
    const d      = difference;
    const result = [
      `-- ${number} of ${total}: ${d.item.source}; mode ${d.mode.name}`,
      ...DiffReport.#inputLines('input', d.item)
    ];

    if (d.baselineInput.key !== d.item.key) {
      result.push(...DiffReport.#inputLines('baseline input', d.baselineInput));
    }

    if (d.treeInput.key !== d.item.key) {
      result.push(...DiffReport.#inputLines('tree input', d.treeInput));
    }

    if (d.baselineArgs.join('\u0000') === d.treeArgs.join('\u0000')) {
      result.push(`  args: ${d.treeArgs.join(' ')}`);
    } else {
      result.push(`  baseline args: ${d.baselineArgs.join(' ')}`);
      result.push(`  tree args: ${d.treeArgs.join(' ')}`);
    }

    result.push(...DiffReport.#outcomeLines('baseline', d.baseline));
    result.push(...DiffReport.#outcomeLines('tree', d.tree));

    return result;
  }

  /**
   * Makes the lines that show a text, each prefixed with `  | `. A control
   * character other than a newline or a tab is shown as `\u{<hex>}`; a text
   * that does not end with a newline is followed by a line stating that;
   * and a text longer than {@link #SHOW_LIMIT} characters is cut there, with
   * a line stating how much more there is.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The lines.
   */
  static textLines(text) {
    const cut    = (text.length > DiffReport.#SHOW_LIMIT)
      ? text.slice(0, DiffReport.#SHOW_LIMIT)
      : text;
    const shown  = [...cut].map((c) => {
      const code    = c.charCodeAt(0);
      const control = ((code < 0x20) && (c !== '\n') && (c !== '\t'))
        || (code === 0x7f);
      return control ? `\\u{${code.toString(16)}}` : c;
    }).join('');
    const lines  = shown.split('\n');
    const result = [];

    if (lines.at(-1) === '') {
      lines.pop();
    }

    for (const line of lines) {
      result.push(`    | ${line}`);
    }

    if (cut.length < text.length) {
      result.push(`    (${text.length - cut.length} more characters not shown)`);
    } else if (!text.endsWith('\n')) {
      result.push('    (no newline at the end)');
    }

    return result;
  }

  /**
   * Makes the lines that show an input.
   *
   * @param {string} label What it is.
   * @param {CorpusItem} input The input.
   * @returns {Array<string>} The lines.
   */
  static #inputLines(label, input) {
    if (input.bytes.length === 0) {
      return [`  ${label} (${input.format}): empty`];
    }

    return [
      `  ${label} (${input.format}):`,
      ...DiffReport.textLines(DiffReport.#DECODER.decode(input.bytes))
    ];
  }

  /**
   * Makes the lines that show an outcome.
   *
   * @param {string} label Whose it is.
   * @param {RunOutcome} outcome The outcome.
   * @returns {Array<string>} The lines.
   */
  static #outcomeLines(label, outcome) {
    const result = [`  ${label}: status ${outcome.status}`];

    for (const [name, text] of [['stdout', outcome.stdout],
      ['stderr', outcome.stderr]]) {
      if (text === '') {
        result.push(`   ${name}: empty`);
      } else {
        result.push(`   ${name}:`, ...DiffReport.textLines(text));
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
