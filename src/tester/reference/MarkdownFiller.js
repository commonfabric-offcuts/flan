/**
 * The filling of Markdown text to the width the docs are wrapped to, for text
 * which is written into a place other than the one it was wrapped for. The
 * paragraphs and the list items are filled. A fenced block, a `<pre>` block, a
 * table, a quote, and an HTML comment are kept as they are. This is not a full
 * Markdown parser: a code block made by indentation is not told from text, and
 * so a doc comment uses a fence. Runtime-neutral.
 */
export class MarkdownFiller {
  /** @type {string} What begins the first line. */
  #first;

  /** @type {string} What begins each other line which is not empty. */
  #rest;

  /** @type {Array<string>} The lines made so far. */
  #lines = [];

  /**
   * @type {?{ first: string, rest: string, words: Array<string> }} The
   * paragraph being read: what begins its first line and its others, and its
   * words; or `null` between paragraphs.
   */
  #paragraph = null;

  /**
   * Constructs an instance, for one text.
   *
   * @param {string} first What begins the first line.
   * @param {string} rest What begins each other line which is not empty: the
   *   indentation of a list item's text, say.
   */
  constructor(first, rest) {
    this.#first = first;
    this.#rest  = rest;
  }

  //
  // Instance members
  //

  /**
   * Adds a line as it is.
   *
   * @param {string} line The line.
   */
  #addLine(line) {
    const start = (this.#lines.length === 0) ? this.#first : this.#rest;

    this.#lines.push(`${start}${line}`.trimEnd());
  }

  /** Ends the paragraph being read, if there is one, and adds its lines. */
  #endParagraph() {
    if (this.#paragraph === null) {
      return;
    }

    const { first, rest, words } = this.#paragraph;
    let   line = first + words[0];

    for (const word of words.slice(1)) {
      const start = (this.#lines.length === 0) ? this.#first : this.#rest;
      const width = start.length + line.length + 1 + word.length;

      if ((width > MarkdownFiller.WIDTH)
          && !MarkdownFiller.#MARKER_REGEX.test(word)) {
        this.#addLine(line);
        line = rest + word;
      } else {
        line = `${line} ${word}`;
      }
    }

    this.#addLine(line);
    this.#paragraph = null;
  }

  /**
   * Fills the text.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The lines.
   */
  #fill(text) {
    /** @type {?RegExp} */
    let verbatimEnd = null;

    for (const line of text.split('\n')) {
      if (verbatimEnd !== null) {
        this.#addLine(line);
        verbatimEnd = verbatimEnd.test(line) ? null : verbatimEnd;
        continue;
      }

      const fence = /^\s*(`{3,}|~{3,})/.exec(line);
      const item  = /^(\s*)((?:[*+-]|\d+[.)])\s+)(.*)$/.exec(line);

      if (fence) {
        this.#endParagraph();
        this.#addLine(line);
        verbatimEnd = new RegExp(`^\\s*${fence[1]}${fence[1][0]}*\\s*$`);
      } else if (/^\s*<pre\b/.test(line)) {
        this.#endParagraph();
        this.#addLine(line);
        verbatimEnd = line.includes('</pre>') ? null : /<\/pre>/;
      } else if (/^\s*(?:[|>]|<!--|$)/.test(line)) {
        this.#endParagraph();
        this.#addLine(line);
      } else if (item) {
        this.#endParagraph();
        this.#paragraph = {
          first: item[1] + item[2],
          rest:  ' '.repeat(item[1].length + item[2].length),
          words: MarkdownFiller.#wordsOf(item[3])
        };
      } else if (this.#paragraph === null) {
        const indent = line.slice(0, line.length - line.trimStart().length);

        this.#paragraph = {
          first: indent,
          rest:  indent,
          words: MarkdownFiller.#wordsOf(line)
        };
      } else {
        this.#paragraph.words = MarkdownFiller.#wordsOf(
          [...this.#paragraph.words, line].join(' '));
      }
    }

    this.#endParagraph();

    return this.#lines;
  }

  //
  // Static members
  //

  /** @type {number} The width lines are filled to. */
  static WIDTH = 80;

  /**
   * @type {RegExp} Matcher for a word which would mean something else at the
   * start of a line (a list item, a heading, a quote, a table, a fence, an
   * HTML block), and so never begins one.
   */
  static #MARKER_REGEX =
    /^(?:[*+-]$|\d+[.)]$|#{1,6}$|[>|]|=+$|-+$|`{3}|~{3}|<!--|<pre\b)/;

  /**
   * @type {number} The length up to which a code span is kept on one line,
   * so that only one which is most of a line by itself is ever broken.
   */
  static #MAX_UNBROKEN = 72;

  /**
   * Fills text.
   *
   * @param {string} text The text.
   * @param {string} [first] What begins the first line; nothing by default.
   * @param {string} [rest] What begins each other line which is not empty;
   *   nothing by default.
   * @returns {Array<string>} The lines.
   */
  static fill(text, first = '', rest = '') {
    return new MarkdownFiller(first, rest).#fill(text);
  }

  /**
   * Splits text into the words which a line may be broken between, a code
   * span of up to {@link MarkdownFiller.#MAX_UNBROKEN} being in one.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The words, at least one (which may be empty).
   */
  static #wordsOf(text) {
    const result = [];

    for (const word of text.trim().split(/\s+/)) {
      const last   = result.at(-1);
      const isOpen = ((last?.split('`').length ?? 1) % 2) === 0;

      if (isOpen
          && (last.length + 1 + word.length
            <= MarkdownFiller.#MAX_UNBROKEN)) {
        result[result.length - 1] = `${last} ${word}`;
      } else {
        result.push(word);
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
