/**
 * @typedef {'comment' | 'escape' | 'function' | 'keyword' | 'literal'
 *   | 'property' | 'string' | 'symbol' | 'type'} TypeTokenKind A kind of token
 *   which the site's style sheet has a color for.
 */
/**
 * @typedef {{ text: string, kind: ?TypeTokenKind }} TypeRun A run of text
 *   within a line, and the kind of token it is of, or `null` if it has no
 *   color.
 */

/**
 * Code, with the kind of token each of its characters is of. Runtime-neutral.
 */
export class HighlightedCode {
  /** @type {string} The code. */
  #text;

  /**
   * @type {ReadonlyArray<?TypeTokenKind>} The kind of each character (UTF-16
   * code unit) of the code.
   */
  #kinds;

  /**
   * Constructs an instance.
   *
   * @param {string} text The code.
   * @param {Array<?TypeTokenKind>} kinds The kind of each character.
   */
  constructor(text, kinds) {
    if (text.length !== kinds.length) {
      throw new Error(`Expected ${text.length} kinds; got ${kinds.length}.`);
    }

    this.#text  = text;
    this.#kinds = Object.freeze([...kinds]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<?TypeTokenKind>} The kind of each character. */
  get kinds() {
    return this.#kinds;
  }

  /**
   * @returns {Array<Array<TypeRun>>} The lines, each as the runs of its
   * characters which are of the same kind.
   */
  get lines() {
    let line = /** @type {Array<TypeRun>} */ ([]);

    const result = [line];

    for (let at = 0; at < this.#text.length; at++) {
      const text = this.#text[at];
      const kind = this.#kinds[at];
      const run  = line.at(-1);

      if (text === '\n') {
        line = [];
        result.push(line);
      } else if (run?.kind === kind) {
        run.text += text;
      } else {
        line.push({ text, kind });
      }
    }

    return result;
  }

  /** @returns {string} The code. */
  get text() {
    return this.#text;
  }

  //
  // Static members
  //

  /** @type {string} What the CLI writes before each file's code. */
  static #BEFORE = '<div class="highlight">\n<pre><code>';

  /** @type {string} What the CLI writes after each file's code. */
  static #AFTER = '</code></pre>\n</div>\n';

  /** @type {RegExp} Matcher for one thing in the CLI's HTML. */
  static #HTML_REGEX =
    /<span class='(?<open>[^']*)'>|(?<close><\/span>)|&(?<reference>#?\w+);|(?<plain>[^<&])/y;

  /**
   * @type {ReadonlyMap<string, ?TypeTokenKind>} The kind of token for each
   * capture of the grammars' `highlights.scm`, or `null` for none. One which is
   * not here has the kind of the longest which its name begins with.
   */
  static #KINDS = new Map([
    ['attribute',             'keyword'],
    ['boolean',               'literal'],
    ['comment',               'comment'],
    ['constant',              'literal'],
    ['constructor',           'type'],
    ['function',              'function'],
    ['keyword',               'keyword'],
    ['label',                 null],
    ['number',                'literal'],
    ['operator',              null],
    ['property',              'property'],
    ['punctuation',           null],
    ['punctuation.special',   'escape'],
    ['string',                'string'],
    ['string.escape',         'escape'],
    ['string.special.symbol', 'symbol'],
    ['type',                  'type'],
    ['variable',              null],
    ['variable.special',      'keyword']
  ]);

  /** @type {ReadonlyMap<string, string>} The character references it uses. */
  static #REFERENCES = new Map([
    ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['#39', '\'']
  ]);

  /**
   * @returns {object} The configuration for the CLI, as its `--config-path`
   * takes it in JSON. The CLI marks only what its theme names, and by default
   * takes the theme of whoever runs it.
   */
  static get CLI_CONFIG() {
    return {
      'parser-directories': [],
      'theme': Object.fromEntries(
        [...HighlightedCode.#KINDS.keys()].map((name) => [name, null]))
    };
  }

  /**
   * Reads the output of `tree-sitter highlight --html --layout fragment
   * --style minimal`, over any number of files, run with
   * {@link HighlightedCode.CLI_CONFIG}.
   *
   * @param {string} html The output.
   * @returns {Array<HighlightedCode>} The code of each file, in order.
   */
  static allFromHtml(html) {
    const result = [];
    let   at     = 0;

    while (at < html.length) {
      const start = at + HighlightedCode.#BEFORE.length;
      const end   = html.indexOf(HighlightedCode.#AFTER, start);

      if (!html.startsWith(HighlightedCode.#BEFORE, at) || (end < 0)) {
        throw HighlightedCode.#unexpected(html, at);
      }

      result.push(HighlightedCode.#fromHtml(html.slice(start, end)));
      at = end + HighlightedCode.#AFTER.length;
    }

    return result;
  }

  /**
   * Joins pieces of code, one after another.
   *
   * @param {Array<HighlightedCode>} pieces The pieces.
   * @returns {HighlightedCode} The whole.
   */
  static join(pieces) {
    return new HighlightedCode(
      pieces.map((piece) => piece.text).join(''),
      pieces.flatMap((piece) => piece.kinds));
  }

  /**
   * Makes an instance with no colors.
   *
   * @param {string} text The code.
   * @returns {HighlightedCode} The instance.
   */
  static plain(text) {
    return new HighlightedCode(text, new Array(text.length).fill(null));
  }

  /**
   * Reads the code of one file.
   *
   * @param {string} html The HTML.
   * @returns {HighlightedCode} The code.
   */
  static #fromHtml(html) {
    const regex = new RegExp(HighlightedCode.#HTML_REGEX);
    const open  = /** @type {Array<?TypeTokenKind>} */ ([]);
    const kinds = /** @type {Array<?TypeTokenKind>} */ ([]);
    let   text  = '';

    while (regex.lastIndex < html.length) {
      const at     = regex.lastIndex;
      const groups = regex.exec(html)?.groups ?? {};

      if (groups.open !== undefined) {
        // The class is the name of a capture, with spaces for its dots.
        const kind =
          HighlightedCode.#KINDS.get(groups.open.replaceAll(' ', '.'));

        if (kind === undefined) {
          throw HighlightedCode.#unexpected(html, at);
        }

        open.push(kind);
      } else if (groups.close !== undefined) {
        open.pop();
      } else {
        const char =
          groups.plain ?? HighlightedCode.#REFERENCES.get(groups.reference);

        if (char === undefined) {
          throw HighlightedCode.#unexpected(html, at);
        }

        text += char;
        kinds.push(open.at(-1) ?? null);
      }
    }

    return new HighlightedCode(text, kinds);
  }

  /**
   * Makes the error for output which is not in the expected form.
   *
   * @param {string} html The output.
   * @param {number} at Where in it.
   * @returns {Error} The error.
   */
  static #unexpected(html, at) {
    return new Error(`Unexpected output from the Tree-sitter CLI: ${html.slice(at, at + 60)}`);
  }

  static {
    Object.freeze(this);
  }
}
