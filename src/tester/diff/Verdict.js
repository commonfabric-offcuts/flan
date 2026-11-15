import { RewriteRule } from './RewriteRule.js';
import { RunOutcome } from './RunOutcome.js';

/**
 * How two builds' outcomes of one run compare (see {@link Verdict.compare}):
 * identical; explained by rewrite rules, labeled with the names of the rules
 * that explain it; or unexplained, labeled with the class of the difference,
 * a normalized description such as `stdout differs` or `status 0 against 1`.
 */
export class Verdict {
  /** @type {string} The kind: `identical`, `explained`, or `unexplained`. */
  #kind;

  /**
   * @type {string} For an explained difference, the names of the rules that
   * explain it, joined by ` + `; for an unexplained one, its class; empty for
   * identical outcomes.
   */
  #label;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind.
   * @param {string} label The label.
   */
  constructor(kind, label) {
    this.#kind  = kind;
    this.#label = label;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The kind: `identical`, `explained`, or `unexplained`. */
  get kind() {
    return this.#kind;
  }

  /**
   * @returns {string} The rule names of an explained difference, the class
   * of an unexplained one, or empty.
   */
  get label() {
    return this.#label;
  }

  //
  // Static members
  //

  /** @type {Verdict} The verdict for identical outcomes. */
  static IDENTICAL = new Verdict('identical', '');

  /**
   * @type {RegExp} Matcher for a location in an error message:
   * `:<line>:<column>:`, as in `fvi: stdin:1:3: Expected ...`.
   */
  static #LOCATION_REGEX = /:(\d+):(\d+):/g;

  /**
   * Compares the outcomes of one run by the baseline and by the tree. They
   * are identical when the status, stdout, and stderr are. Otherwise the
   * rules, if any, rewrite the baseline's stdout and stderr, in turn, and if
   * that makes them identical, the difference is explained, by the rules that
   * changed something. Otherwise it is unexplained, and classed by what
   * still differs after the rewrite (see {@link Verdict.classOf}).
   *
   * @param {RunOutcome} baseline The baseline's outcome.
   * @param {RunOutcome} tree The tree's outcome.
   * @param {ReadonlyArray<RewriteRule>} [rules] The rules.
   * @returns {Verdict} The verdict.
   */
  static compare(baseline, tree, rules = []) {
    if (baseline.equals(tree)) {
      return Verdict.IDENTICAL;
    }

    const changedBy = new Set();
    const rewritten = (rules.length === 0)
      ? baseline
      : new RunOutcome(baseline.status,
        RewriteRule.applyAll(rules, baseline.stdout, changedBy),
        RewriteRule.applyAll(rules, baseline.stderr, changedBy));

    if (rewritten.equals(tree)) {
      return new Verdict('explained', [...changedBy].join(' + '));
    }

    return new Verdict('unexplained', Verdict.classOf(rewritten, tree));
  }

  /**
   * Gets the class of a difference between two outcomes, a description of
   * what differs, normalized so that differences of one kind share it:
   *
   * * `status <a> against <b>`, when the statuses differ (`-1` standing for
   *   a run that ended without a status);
   * * otherwise, with the same status, `stdout differs`, `stderr differs`, or
   *   `stdout and stderr differ`, each preceded by `both fail; ` when the
   *   status is not 0, except that:
   * * stderr alone differing only in the numbers of its locations
   *   (`:<line>:<column>:`) is `stderr differs only in column numbers`, or
   *   `... only in column number (shifted by <n>)` when every column moved
   *   by the same amount, or `... only in line and column numbers`; and
   * * stderr alone differing otherwise, with both failing, is `both fail
   *   with different messages`.
   *
   * @param {RunOutcome} a The one outcome.
   * @param {RunOutcome} b The other.
   * @returns {string} The class.
   */
  static classOf(a, b) {
    if (a.status !== b.status) {
      return `status ${a.status} against ${b.status}`;
    }

    const fails   = (a.status !== 0) ? 'both fail; ' : '';
    const outSame = a.stdout === b.stdout;
    const errSame = a.stderr === b.stderr;

    if (!outSame) {
      return errSame
        ? `${fails}stdout differs`
        : `${fails}stdout and stderr differ`;
    }

    const shift = Verdict.#locationShift(a.stderr, b.stderr);

    if (shift !== null) {
      return `stderr differs only in ${shift}`;
    }

    return (a.status === 0)
      ? 'stderr differs'
      : 'both fail with different messages';
  }

  /**
   * Describes how two texts differ in their locations, if that is all they
   * differ in.
   *
   * @param {string} a The one text.
   * @param {string} b The other.
   * @returns {?string} `column number (shifted by <n>)`, `column numbers`,
   *   or `line and column numbers`; or `null` if the texts differ in more
   *   than their locations' numbers.
   */
  static #locationShift(a, b) {
    const blank = (text) => text.replaceAll(Verdict.#LOCATION_REGEX, ':_:_:');

    if (blank(a) !== blank(b)) {
      return null;
    }

    const aLocations = [...a.matchAll(Verdict.#LOCATION_REGEX)];
    const bLocations = [...b.matchAll(Verdict.#LOCATION_REGEX)];
    const shifts     = new Set();

    for (let i = 0; i < aLocations.length; i++) {
      if (aLocations[i][1] !== bLocations[i][1]) {
        return 'line and column numbers';
      }

      shifts.add(Number(bLocations[i][2]) - Number(aLocations[i][2]));
    }

    // The texts differ, and only in columns, so one shift for every location
    // is not 0.
    if (shifts.size === 1) {
      const [n] = shifts;
      return `column number (shifted by ${(n > 0) ? '+' : ''}${n})`;
    }

    return 'column numbers';
  }

  static {
    Object.freeze(this);
  }
}
