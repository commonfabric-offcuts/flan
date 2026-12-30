import { ParserResult } from './ParserResult.js';
import { ParserTask } from './ParserTask.js';

/** @typedef {import('../diff/CorpusItem.js').CorpusItem} CorpusItem */

/**
 * The report of a comparison of the parser in Flan with the built-in one: how
 * many texts came to each end, by form, and then the first few on which the
 * parsers do not agree, shortest first, each with its text, where it is not too
 * long, and what the parsers made of it. Runtime-neutral.
 */
export class ParserReport {
  /** @type {ReadonlyArray<ParserResult>} The results. */
  #results;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<ParserResult>} results The results.
   */
  constructor(results) {
    this.#results = results;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} How many of the results are problems. */
  get problemCount() {
    return this.#results.filter((r) => r.isProblem).length;
  }

  /** @returns {number} How many texts both parsers made the same AST of. */
  get sameCount() {
    return this.#results.filter((r) => r.end === 'same').length;
  }

  /**
   * Gets the lines of the report.
   *
   * @returns {Array<string>} The lines.
   */
  lines() {
    const result = ParserTask.FORMS
      .map((form) => this.#countsLine(form)).filter((line) => line !== null);

    // The results of one text in several forms are mostly of the same problem.
    const byItem = new Map();

    for (const r of this.#results) {
      if (r.isProblem) {
        const { item } = r.task;

        byItem.set(item, [...(byItem.get(item) ?? []), r]);
      }
    }

    const texts = [...byItem].sort(([a], [b]) =>
      (a.bytes.length - b.bytes.length) || ((a.key < b.key) ? -1 : 1));

    for (const [item, problems] of texts.slice(0, ParserReport.#MAX_SHOWN)) {
      result.push('', ...ParserReport.#problemLines(item, problems));
    }

    if (texts.length > ParserReport.#MAX_SHOWN) {
      result.push('', `And ${texts.length - ParserReport.#MAX_SHOWN} more `
        + 'text(s), each at least as long.');
    }

    return result;
  }

  /**
   * Makes the line which counts the ends of one form's comparisons.
   *
   * @param {string} form The form.
   * @returns {?string} The line, or `null` if there are none of the form.
   */
  #countsLine(form) {
    const ends   = this.#results.filter((r) => r.task.form === form)
      .map((r) => r.end);
    const counts = Object.keys(ParserResult.ENDS)
      .map((end) => [ends.filter((e) => e === end).length, end])
      .filter(([count]) => count !== 0)
      .map(([count, end]) => `${count} ${end}`);

    return (counts.length === 0)
      ? null
      : `${`${form}:`.padEnd(ParserReport.#FORM_WIDTH)} ${counts.join(', ')}`;
  }

  //
  // Static members
  //

  /** @type {number} The most texts to show the problems of. */
  static #MAX_SHOWN = 10;

  /** @type {number} The most lines of a text to show. */
  static #MAX_TEXT_LINES = 30;

  /** @type {number} The width of the longest form and its colon. */
  static #FORM_WIDTH = Math.max(...ParserTask.FORMS.map((f) => f.length)) + 1;

  /**
   * Makes the lines which show the problems of one text.
   *
   * @param {CorpusItem} item The text.
   * @param {ReadonlyArray<ParserResult>} problems The problems.
   * @returns {Array<string>} The lines.
   */
  static #problemLines(item, problems) {
    const text  = new TextDecoder().decode(item.bytes).replace(/\n$/, '');
    const lines = text.split('\n');
    const more  = lines.length - ParserReport.#MAX_TEXT_LINES;

    // The same thing is mostly wrong in each form.
    const forms = new Map();

    for (const { task, end, why } of problems) {
      const what = `${end}: ${why}`;

      forms.set(what, [...(forms.get(what) ?? []), task.form]);
    }

    return [
      `== ${item.source}`,
      ...lines.slice(0, ParserReport.#MAX_TEXT_LINES).map((l) => `  | ${l}`),
      ...((more > 0) ? [`  (${more} more lines)`] : []),
      ...[...forms].map(([what, names]) => `${names.join(', ')}: ${what}`)
    ];
  }

  static {
    Object.freeze(this);
  }
}
