/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./Difference.js').Difference} Difference */

/**
 * The search for a small input which shows the difference that a larger one
 * does. It takes the text as tokens (words, numbers, strings, runs of
 * whitespace, and single characters), and tries smaller texts:
 *
 * * with a line left out, alone or with `0` in place of a name in it wherever
 *   else that is, since a declaration cannot go while the name is used;
 * * with a stretch of the tokens left out, from half of them down to one;
 * * with a bracketed group emptied, taken out of its brackets, or replaced by
 *   `0`, or its whole line replaced by one of the group's elements; and
 * * with a string cut.
 *
 * It keeps each one which still shows a difference of the same kind (see
 * {@link Difference}), and goes on from there until none does, or it reaches
 * its limit on comparisons or on time. An instance is for one difference.
 * Runtime-neutral.
 *
 * Leaving out ever shorter stretches for as long as the failure remains is a
 * simple form of delta debugging (see the References in
 * `src/tester/README.md`).
 */
export class Minimizer {
  /**
   * @type {(item: CorpusItem, mode: BaseMode) => Promise<?Difference>} Function
   * that compares the builds on one item.
   */
  #compare;

  /** @type {Difference} The difference to find an input for. */
  #original;

  /** @type {Difference} The difference of the smallest input so far. */
  #best;

  /** @type {Array<string>} The tokens of the smallest input so far. */
  #tokens = [];

  /** @type {number} How many comparisons are left to make. */
  #runsLeft;

  /** @type {number} When to stop, as `Date.now()` gives it. */
  #endMsec;

  /**
   * Constructs an instance.
   *
   * @param {Difference} difference The difference.
   * @param {(item: CorpusItem, mode: BaseMode) => Promise<?Difference>} compare
   *   Function that compares the builds on one item, and gives the unexplained
   *   difference, or `null` if there is none.
   * @param {object} [limits] The limits.
   * @param {number} [limits.maxRuns] The most comparisons to make.
   * @param {number} [limits.maxMsec] About the most time to take, in msec.
   */
  constructor(difference, compare, { maxRuns = 3000, maxMsec = 30000 } = {}) {
    this.#original = difference;
    this.#best     = difference;
    this.#compare  = compare;
    this.#runsLeft = maxRuns;
    this.#endMsec  = Date.now() + maxMsec;
  }

  //
  // Instance members
  //

  /**
   * Runs the search.
   *
   * @returns {Promise<Difference>} The difference of the smallest input found,
   *   which is the original one if no smaller input shows it, or if its text is
   *   not UTF-8.
   */
  async run() {
    let text;

    try {
      text = Minimizer.#DECODER.decode(this.#original.item.bytes);
    } catch {
      return this.#original;
    }

    this.#tokens = Minimizer.#tokensOf(text);

    for (;;) {
      const before = this.#best;

      await this.#leaveOutLines();
      await this.#leaveOutStretches();
      await this.#reduceGroups();
      await this.#cutStrings();

      if (this.#best === before) {
        return this.#best;
      }
    }
  }

  /**
   * Tries a text, and takes it as the smallest one so far if it is smaller and
   * shows the difference.
   *
   * @param {ReadonlyArray<string>} tokens The text's tokens.
   * @returns {Promise<boolean>} Whether it was taken.
   */
  async #accept(tokens) {
    const current = this.#tokens.join('');
    const text    = tokens.join('');

    if ((text.length >= current.length) || (this.#runsLeft === 0)
        || (Date.now() > this.#endMsec)) {
      return false;
    }

    this.#runsLeft--;

    const { item, mode, kind } = this.#original;
    const smaller = item.withText(item.format, Minimizer.#ENCODER.encode(text));
    const found   =
      mode.takes(smaller) ? await this.#compare(smaller, mode) : null;

    if (found?.kind !== kind) {
      return false;
    }

    this.#best   = found;
    this.#tokens = Minimizer.#tokensOf(text);
    return true;
  }

  /**
   * Tries a text in place of part of the smallest one so far, as
   * {@link #accept} does.
   *
   * @param {number} at The index of the first token to replace.
   * @param {number} count How many tokens to replace.
   * @param {ReadonlyArray<string>} [replacement] What to put there.
   * @returns {Promise<boolean>} Whether it was taken.
   */
  #acceptReplacing(at, count, replacement = []) {
    return this.#accept(this.#tokens.toSpliced(at, count, ...replacement));
  }

  /** Tries each string cut to nothing, or to either half. */
  async #cutStrings() {
    for (let at = 0; at < this.#tokens.length; at++) {
      const token = this.#tokens[at];

      if ((token.length <= 2) || !token.startsWith('"')) {
        continue;
      }

      const content = token.slice(1, -1);
      const half    = Math.floor(content.length / 2);

      for (const cut of ['', content.slice(0, half), content.slice(half)]) {
        if (await this.#acceptReplacing(at, 1, [`"${cut}"`])) {
          // Try the same string again, as it now is.
          at--;
          break;
        }
      }
    }
  }

  /**
   * Tries leaving out each line. If that alone does not do, tries it with `0`
   * in place of one of the line's names wherever else the program has that.
   */
  async #leaveOutLines() {
    let from = 0;

    while (from < this.#tokens.length) {
      const end   = this.#lineEnd(from);
      const line  = this.#tokens.slice(from, end);
      const rest  = this.#tokens.toSpliced(from, end - from);
      const names = new Set(line.filter(
        (t) => /^[A-Za-z_]\w*$/.test(t) && rest.includes(t)));
      let   taken = await this.#accept(rest);

      if (taken) {
        continue;
      }

      for (const name of names) {
        taken = await this.#accept(rest.map((t) => ((t === name) ? '0' : t)));

        if (taken) {
          break;
        }
      }

      if (!taken) {
        from = end;
      }
    }
  }

  /** Tries leaving out stretches of tokens, longer ones first. */
  async #leaveOutStretches() {
    for (let size = Math.ceil(this.#tokens.length / 2); size >= 1;
      size = Math.floor(size / 2)) {
      let at = 0;

      while (at < this.#tokens.length) {
        if (!await this.#acceptReplacing(at, size)) {
          at += size;
        }
      }
    }
  }

  /** Tries reducing each bracketed group. */
  async #reduceGroups() {
    for (let at = 0; at < this.#tokens.length; at++) {
      const end = this.#groupEnd(at);

      if (end === null) {
        continue;
      }

      const [open, close] = [this.#tokens[at], this.#tokens[end]];
      const inside        = this.#tokens.slice(at + 1, end);

      if (await this.#acceptReplacing(at, end + 1 - at, ['0'])
          || await this.#acceptReplacing(at, end + 1 - at, [open, close])
          || await this.#acceptReplacing(at, end + 1 - at, inside)) {
        continue;
      }

      const lineStart = this.#tokens.slice(0, at)
        .findLastIndex((t) => t.includes('\n')) + 1;
      const lineEnd   = this.#lineEnd(end);

      for (const element of this.#elementsOf(at, end)) {
        if (await this.#acceptReplacing(
          lineStart, lineEnd - lineStart, [...element, '\n'])) {
          break;
        }
      }
    }
  }

  /**
   * Gets the elements of a bracketed group: what is between its commas.
   *
   * @param {number} at The index of the bracket which opens it.
   * @param {number} end The index of the one which closes it.
   * @returns {Array<Array<string>>} The tokens of each.
   */
  #elementsOf(at, end) {
    const result = [[]];

    for (let i = at + 1; i < end; i++) {
      if (this.#tokens[i] === ',') {
        result.push([]);
        continue;
      }

      // A group within it is part of one element, commas and all.
      const last = this.#groupEnd(i) ?? i;
      /** @type {Array<string>} */ (result.at(-1))
        .push(...this.#tokens.slice(i, last + 1));
      i = last;
    }

    return result;
  }

  /**
   * Finds the end of a bracketed group.
   *
   * @param {number} at The index of a token.
   * @returns {?number} The index of the bracket which closes the group which
   *   the token opens, or `null` if it opens none.
   */
  #groupEnd(at) {
    let depth = 0;

    for (let i = at; i < this.#tokens.length; i++) {
      if (['(', '[', '{'].includes(this.#tokens[i])) {
        depth++;
      } else if ([')', ']', '}'].includes(this.#tokens[i])) {
        depth--;
      }

      if (depth <= 0) {
        return (i === at) ? null : i;
      }
    }

    return null;
  }

  /**
   * Finds the end of the line which a token is in.
   *
   * @param {number} at The index of the token.
   * @returns {number} The index after the line's last token, which is the one
   *   with its line break.
   */
  #lineEnd(at) {
    const found = this.#tokens.findIndex(
      (t, i) => (i >= at) && t.includes('\n'));

    return (found < 0) ? this.#tokens.length : (found + 1);
  }

  //
  // Static members
  //

  /** @type {TextDecoder} Decoder of inputs, failing on non-UTF-8. */
  static #DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  /** @type {TextEncoder} Encoder of inputs. */
  static #ENCODER = new TextEncoder();

  /** @type {RegExp} Matcher for a token. */
  static #TOKEN_REGEX = /\s+|\w+|"(?:[^"\\\n]|\\.)*"|./gsu;

  /**
   * Splits a text into tokens, which are the whole of it.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The tokens.
   */
  static #tokensOf(text) {
    return text.match(Minimizer.#TOKEN_REGEX) ?? [];
  }

  static {
    Object.freeze(this);
  }
}
