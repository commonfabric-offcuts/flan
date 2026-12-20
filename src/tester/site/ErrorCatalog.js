import { SitePaths } from './SitePaths.js';

/**
 * @typedef {{ name: string, line: number, text: string }} TypeCatalogEntry
 *   One entry of the catalog: the name of its problem; the line of
 *   `ProblemDocs.js` where the problem's docs begin, from 1, or `0` if it has
 *   none there; and the entry's text, Markdown.
 */
/**
 * @typedef {{ name: string, opt: boolean, kind: string }} TypeProblemField
 *   A field of a problem's payload, as `ProblemCatalog` gives it.
 */
/**
 * @typedef {{ names: () => Array<string>,
 *   fieldsOf: (name: string) => Array<TypeProblemField>,
 *   tagOf: (name: string) => string,
 *   endsRun: (name: string) => boolean }} TypeProblemCatalog
 *   What is used of the library's `ProblemCatalog`.
 */
/**
 * @typedef {{ docOf: (name: string) => ?string,
 *   templatesOf: (name: string) => Array<string> }} TypeProblemDocs
 *   What is used of the library's `ProblemDocs`.
 */

/**
 * The entries of the manual's catalog of runtime errors, made from the code:
 * one for each problem of `ProblemCatalog`, in the order of their names, with
 * its tag and fields, the templates of its message, and its description from
 * `ProblemDocs`, as Markdown. The description is written relative to the page
 * of the catalog, `docs/manual/flan/errors.md`, and so is everything else in
 * an entry. Runtime-neutral: the caller hands in the two classes of the built
 * library, and the text of `ProblemDocs.js`, where the line of each problem's
 * docs is found.
 *
 * The page's own text has no entries. In their place it has a paragraph which
 * tells a reader of the file where to read them: it links to the catalog on
 * the site, by its URL ({@link ErrorCatalog.URL}). The page which the site
 * makes, and whose anchors other pages link to, is the page's text with the
 * entries in place of that paragraph ({@link #pageOf}).
 */
export class ErrorCatalog {
  /** @type {ReadonlyArray<TypeCatalogEntry>} The entries, in order. */
  #entries;

  /**
   * @type {ReadonlyArray<string>} The problems found in the code, each with
   * its place.
   */
  #problems;

  /**
   * Constructs an instance.
   *
   * @param {TypeProblemCatalog} catalog The library's `ProblemCatalog`.
   * @param {TypeProblemDocs} docs The library's `ProblemDocs`.
   * @param {string} docsText The text of `ProblemDocs.js`.
   */
  constructor(catalog, docs, docsText) {
    const lines    = docsText.split('\n');
    const problems = [];

    this.#entries = Object.freeze(catalog.names().map((name) => {
      const start = `['${name}', {`;
      const line  = lines.findIndex((each) => each.includes(start)) + 1;
      const doc  = docs.docOf(name);

      if ((doc ?? '').trim() === '') {
        problems.push(`${ErrorCatalog.SOURCE}: \`${name}\`: The problem has no description.`);
      }

      return Object.freeze({
        name, line, text: ErrorCatalog.#entryText(catalog, docs, name)
      });
    }));
    this.#problems = Object.freeze(problems);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<TypeCatalogEntry>} The entries, in order. */
  get entries() {
    return this.#entries;
  }

  /**
   * @returns {ReadonlyArray<string>} The problems found in the code, each with
   * its place: a problem with no description.
   */
  get problems() {
    return this.#problems;
  }

  /**
   * Gets the place of an entry's text, for a report: the line of
   * `ProblemDocs.js` where its problem's docs begin, and its problem's name.
   *
   * @param {TypeCatalogEntry} entry The entry.
   * @returns {string} The place.
   */
  placeOf({ name, line }) {
    return `${ErrorCatalog.SOURCE}:${line}: \`${name}\``;
  }

  /**
   * Gets the page of the catalog, as the site makes it: the page's own text,
   * with the entries in place of the paragraph which links to them on the
   * site.
   *
   * @param {string} text The page's own text.
   * @returns {{ text: string, placeOf: (line: number) => string }} The text,
   *   and a function which gets the place of one of its lines, for a report:
   *   the page's own line, or for a line of an entry, the place of the entry
   *   ({@link #placeOf}).
   * @throws {Error} Thrown if the page has no such paragraph, or more than one.
   */
  pageOf(text) {
    const lines          = text.split('\n');
    const { start, end } = ErrorCatalog.#paragraphOf(lines);
    const before         = lines.slice(0, start);
    const after          = lines.slice(end);
    const entryLines     = this.#entries.map(({ text: entryText }) =>
      entryText.split('\n'));
    const inserted       = entryLines.flatMap((each, i) =>
      (i === 0) ? each : ['', ...each]);

    // Where each entry's lines begin and end in the page, counted from 1.
    const spans = [];
    let   at    = before.length + 1;

    for (const [i, each] of entryLines.entries()) {
      const last = at + each.length - 1;

      spans.push({ entry: this.#entries[i], first: at, last });
      at = last + 2;
    }

    const shift = inserted.length - (end - start);

    return {
      text:    [...before, ...inserted, ...after].join('\n'),
      placeOf: (line) => {
        if (line <= before.length) {
          return `${ErrorCatalog.PAGE}:${line}`;
        }

        const found = spans.find(({ first, last }) =>
          (line >= first) && (line <= last));

        return found
          ? this.placeOf(found.entry)
          : `${ErrorCatalog.PAGE}:${line - shift}`;
      }
    };
  }

  //
  // Static members
  //

  /** @type {string} The path of the page of the catalog. */
  static PAGE = 'docs/manual/flan/errors.md';

  /**
   * @type {string} The path of the code which has the problems, their fields,
   * and their messages.
   */
  static CATALOG_SOURCE = 'src/flan-js/error/export/ProblemCatalog.js';

  /** @type {string} The path of the code which has the problems' docs. */
  static SOURCE = 'src/flan-js/error/export/ProblemDocs.js';

  /** @type {string} The URL of the catalog on the site. */
  static URL = `${SitePaths.SITE_URL}manual/flan/errors.html#runtime-error-catalog`;

  /**
   * @type {ReadonlyMap<string, string>} The type which each kind of field of
   * a payload is written as, after `::`: the class of its values, or for a
   * span the type `Span` which the manual declares.
   */
  static #TYPE_NAMES = new Map([
    ['boolean', 'Boolean'],
    ['int',     'Int'],
    ['span',    'Span'],
    ['string',  'String'],
    ['symbol',  'Symbol'],
    ['symbols', '[...Symbol]'],
    ['strings', '[...String]']
  ]);

  /** @type {number} The width the text of an entry is wrapped to. */
  static #WIDTH = 80;

  /**
   * Writes text as a code span, as the manual writes a message template:
   * between double backticks if it has a backtick, padded with spaces if it
   * begins or ends with one.
   *
   * @param {string} text The text.
   * @returns {string} The code span.
   */
  static #codeSpan(text) {
    if (!text.includes('`')) {
      return `\`${text}\``;
    }

    const pad = (text.startsWith('`') || text.endsWith('`')) ? ' ' : '';

    return `\`\`${pad}${text}${pad}\`\``;
  }

  /**
   * Makes the text of the entry of one problem: its name as a heading, its
   * tag and fields, the templates of its message, its description, and
   * whether it ends the run.
   *
   * @param {TypeProblemCatalog} catalog The library's `ProblemCatalog`.
   * @param {TypeProblemDocs} docs The library's `ProblemDocs`.
   * @param {string} name The problem's name.
   * @returns {string} The text.
   */
  static #entryText(catalog, docs, name) {
    const fields = catalog.fieldsOf(name).map(({ name: field, opt, kind }) =>
      `${field} :: ${opt ? '?' : ''}${ErrorCatalog.#typeNameOf(kind)}`);
    const tag    = catalog.tagOf(name);
    const sig    = (fields.length === 0)
      ? `${tag} {}`
      : `${tag} { ${fields.join(', ')} }`;
    const wrap   = ErrorCatalog.#wrap;
    const lines  = [
      `#### ${name}`, '',
      ...wrap(`Problem: \`${sig}\`.`, '', ''), '',
      ...docs.templatesOf(name).flatMap((template) =>
        wrap(ErrorCatalog.#codeSpan(template), '* ', '  ')),
      '',
      ...wrap(docs.docOf(name) ?? '', '', '')
    ];

    if (catalog.endsRun(name)) {
      lines.push('', ...wrap('It ends the run (see [errors which end the '
        + 'run](#errors-which-end-the-run)).', '', ''));
    }

    return lines.join('\n');
  }

  /**
   * Finds the paragraph of a page which links to the catalog on the site.
   *
   * @param {Array<string>} lines The page's lines.
   * @returns {{ start: number, end: number }} The index of its first line, and
   *   that of the line after its last.
   * @throws {Error} Thrown if there is no such paragraph, or more than one.
   */
  static #paragraphOf(lines) {
    const found = lines
      .map((line, i) => (line.includes(`](${ErrorCatalog.URL})`) ? i : -1))
      .filter((i) => i >= 0);

    if (found.length !== 1) {
      throw new Error(`${ErrorCatalog.PAGE}: Expected one paragraph which links to the catalog on the site, \`${ErrorCatalog.URL}\`, where its entries go; found ${found.length}.`);
    }

    let start = found[0];
    let end   = found[0] + 1;

    while ((start > 0) && (lines[start - 1].trim() !== '')) {
      start--;
    }

    while ((end < lines.length) && (lines[end].trim() !== '')) {
      end++;
    }

    return { start, end };
  }

  /**
   * Gets the type which a kind of field of a payload is written as.
   *
   * @param {string} kind The field's kind.
   * @returns {string} Its type, as written.
   * @throws {Error} Thrown if the kind is not one of
   *   {@link ErrorCatalog.#TYPE_NAMES}.
   */
  static #typeNameOf(kind) {
    const result = ErrorCatalog.#TYPE_NAMES.get(kind);

    if (result === undefined) {
      throw new Error(`Unknown field kind: ${kind}`);
    }

    return result;
  }

  /**
   * Splits text into the words {@link ErrorCatalog.#wrap} may break between.
   * A type requirement (`name :: Type`) is one word, so a line never breaks
   * inside one.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The words.
   */
  static #wordsOf(text) {
    const words = [];
    const parts = text.split(/ +/);

    for (let i = 0; i < parts.length; i++) {
      if ((parts[i] === '::') && (words.length !== 0)
          && (i + 1 < parts.length)) {
        words[words.length - 1] += ` :: ${parts[i + 1]}`;
        i++;
      } else {
        words.push(parts[i]);
      }
    }

    return words;
  }

  /**
   * Wraps text at spaces, the first line after `first` and the rest after
   * `rest`.
   *
   * @param {string} text The text.
   * @param {string} first What begins the first line.
   * @param {string} rest What begins each other line.
   * @returns {Array<string>} The lines.
   */
  static #wrap(text, first, rest) {
    const lines = [];
    let   line  = first;
    let   empty = true;

    for (const word of ErrorCatalog.#wordsOf(text)) {
      if (!empty && ((line.length + 1 + word.length) > ErrorCatalog.#WIDTH)) {
        lines.push(line);
        line = rest + word;
      } else {
        line = empty ? (line + word) : `${line} ${word}`;
      }

      empty = false;
    }

    lines.push(line);

    return lines;
  }

  static {
    Object.freeze(this);
  }
}
