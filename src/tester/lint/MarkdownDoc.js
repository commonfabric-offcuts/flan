/**
 * A Markdown file, read as far as the documentation checks need: its fenced
 * code blocks, the links in its prose, and the anchors its headings make.
 * Runtime-neutral (no file access): callers hand in the path and text.
 *
 * This is not a full CommonMark parser. A fence is a line of three or more
 * backticks or tildes, at any indentation (so that a fence inside a list item
 * counts), closed by a line of at least as many of the same character. Prose
 * is everything outside the fences, less code spans and HTML comments. A link
 * is a `](<destination>)` in prose (an inline link or image, whose text may
 * span lines), or an HTML `src="..."` or `href="..."`. Headings are ATX
 * (`# ...`) and setext (a line underlined with `=` or `-`), and their anchors
 * follow GitHub's rules: the heading's text, lowercased, with everything but
 * letters, marks, numbers, connector punctuation, spaces, and hyphens
 * removed, and spaces made hyphens; a repeat gets `-1`, `-2`, and so on.
 */

/** One fenced code block. */
export class FencedBlock {
  /** @type {number} The 1-based line of the opening fence. */
  #line;

  /** @type {string} The info string after the opening fence, trimmed. */
  #info;

  /**
   * @type {ReadonlyArray<string>} The content lines, less the opening
   * fence's indentation.
   */
  #lines;

  /**
   * @type {?string} The HTML comment on the nearest non-blank line before
   * the opening fence, without its `<!--` and `-->` and trimmed, or `null`
   * if that line is not such a comment.
   */
  #comment;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line of the opening fence.
   * @param {string} info The info string.
   * @param {Array<string>} lines The content lines.
   * @param {?string} comment The comment before the block, or `null`.
   */
  constructor(line, info, lines, comment) {
    this.#line    = line;
    this.#info    = info;
    this.#lines   = Object.freeze([...lines]);
    this.#comment = comment;
    Object.freeze(this);
  }

  /**
   * @returns {?string} The HTML comment just before the block (see the
   * field), or `null`.
   */
  get comment() {
    return this.#comment;
  }

  /** @returns {string} The info string. */
  get info() {
    return this.#info;
  }

  /** @returns {number} The line of the opening fence. */
  get line() {
    return this.#line;
  }

  /** @returns {ReadonlyArray<string>} The content lines. */
  get lines() {
    return this.#lines;
  }

  static {
    Object.freeze(this);
  }
}

/** One link in prose. */
export class Link {
  /** @type {number} The 1-based line the destination starts on. */
  #line;

  /** @type {string} The destination, as written. */
  #destination;

  /**
   * Constructs an instance.
   *
   * @param {number} line The line.
   * @param {string} destination The destination.
   */
  constructor(line, destination) {
    this.#line        = line;
    this.#destination = destination;
    Object.freeze(this);
  }

  /** @returns {string} The destination, as written. */
  get destination() {
    return this.#destination;
  }

  /** @returns {number} The line the destination starts on. */
  get line() {
    return this.#line;
  }

  static {
    Object.freeze(this);
  }
}

/** A Markdown file, as described in the header comment. */
export class MarkdownDoc {
  /** @type {string} The path, as given. */
  #path;

  /** @type {ReadonlyArray<FencedBlock>} The fenced blocks, in order. */
  #blocks;

  /** @type {ReadonlyArray<Link>} The links, in order. */
  #links;

  /** @type {Set<string>} The anchors the headings make. */
  #anchors;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path, for reports.
   * @param {string} text The text.
   */
  constructor(path, text) {
    const lines = text.split('\n');
    const prose = [...lines];

    this.#path   = path;
    this.#blocks = Object.freeze(MarkdownDoc.#findBlocks(lines, prose));

    const proseText = MarkdownDoc.#blankOut(prose.join('\n'));

    this.#links   = Object.freeze(MarkdownDoc.#findLinks(proseText));
    this.#anchors = MarkdownDoc.#findAnchors(proseText.split('\n'), prose);

    Object.freeze(this);
  }

  /**
   * @returns {Set<string>} The anchors the headings make, as a new set on
   * each call.
   */
  get anchors() {
    return new Set(this.#anchors);
  }

  /** @returns {ReadonlyArray<FencedBlock>} The fenced blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /** @returns {ReadonlyArray<Link>} The links, in order. */
  get links() {
    return this.#links;
  }

  /** @returns {string} The path. */
  get path() {
    return this.#path;
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a fence line. */
  static #FENCE_REGEX = /^(\s*)(`{3,}|~{3,})(.*)$/;

  /** @type {RegExp} Matcher for a line holding just an HTML comment. */
  static #COMMENT_LINE_REGEX = /^\s*<!--(.*)-->\s*$/;

  /**
   * @type {RegExp} Matcher for a link destination in prose: a `](...)`,
   * with an optional title, or an HTML `src` or `href` attribute.
   */
  static #LINK_REGEX =
    /\]\(\s*(<[^<>\n]*>|[^\s()<]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|\b(?:src|href)="([^"]*)"/g;

  /** @type {RegExp} Matcher for an ATX heading. */
  static #ATX_REGEX = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

  /** @type {RegExp} Matcher for a setext heading's underline. */
  static #SETEXT_REGEX = /^ {0,3}(?:=+|-+)[ \t]*$/;

  /**
   * Makes the anchor (GitHub's "slug") for a heading's text, before any
   * de-duplicating suffix.
   *
   * @param {string} heading The heading's text, as written in Markdown.
   * @returns {string} The anchor.
   */
  static slugOf(heading) {
    const codes = [];
    let   text  = heading.replace(/(`+)(.+?)\1/g, (...match) => {
      codes.push(match[2]);
      return `\uE000${codes.length - 1}\uE000`;
    });

    text = text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>/g, '')
      .replace(/\*+/g, '')
      .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
      .replace(/\uE000(\d+)\uE000/g, (...match) => codes[Number(match[1])]);

    return text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
  }

  /**
   * Finds the fenced blocks, and blanks their lines (fences included) in the
   * given copy of the lines, leaving the prose.
   *
   * @param {Array<string>} lines The lines.
   * @param {Array<string>} prose The copy to blank the blocks out of.
   * @returns {Array<FencedBlock>} The blocks.
   */
  static #findBlocks(lines, prose) {
    const blocks = [];

    for (let at = 0; at < lines.length; at++) {
      const open = MarkdownDoc.#FENCE_REGEX.exec(lines[at]);

      if (!open || (open[2][0] === '`' && open[3].includes('`'))) {
        continue;
      }

      const [, indent, fence, info] = open;
      const content = [];
      const start   = at;

      for (at++; at < lines.length; at++) {
        const close = MarkdownDoc.#FENCE_REGEX.exec(lines[at]);

        if (close && (close[2][0] === fence[0])
            && (close[2].length >= fence.length) && (close[3].trim() === '')) {
          break;
        }

        content.push(MarkdownDoc.#unindent(lines[at], indent.length));
      }

      for (let i = start; (i <= at) && (i < lines.length); i++) {
        prose[i] = '';
      }

      blocks.push(new FencedBlock(
        start + 1, info.trim(), content,
        MarkdownDoc.#commentBefore(lines, start)));
    }

    return blocks;
  }

  /**
   * Finds the HTML comment on the nearest non-blank line before the given
   * one.
   *
   * @param {Array<string>} lines The lines.
   * @param {number} at The index of the line.
   * @returns {?string} The comment's text, trimmed, or `null`.
   */
  static #commentBefore(lines, at) {
    let i = at - 1;

    while ((i >= 0) && (lines[i].trim() === '')) {
      i--;
    }

    const match =
      (i >= 0) ? MarkdownDoc.#COMMENT_LINE_REGEX.exec(lines[i]) : null;

    return match ? match[1].trim() : null;
  }

  /**
   * Removes up to the given number of leading spaces from a line.
   *
   * @param {string} line The line.
   * @param {number} count The most to remove.
   * @returns {string} The line, unindented.
   */
  static #unindent(line, count) {
    let i = 0;

    while ((i < count) && (line[i] === ' ')) {
      i++;
    }

    return line.slice(i);
  }

  /**
   * Replaces code spans and HTML comments in prose with spaces, keeping line
   * breaks, so that offsets and line numbers stay as they were. A run of
   * backticks opens a code span only if a run of the same length closes it
   * before the paragraph ends.
   *
   * @param {string} text The prose.
   * @returns {string} The prose, blanked out.
   */
  static #blankOut(text) {
    const blank = (s) => s.replace(/[^\n]/g, ' ');
    let   result = '';
    let   at     = 0;

    while (at < text.length) {
      if (text.startsWith('<!--', at)) {
        const end  = text.indexOf('-->', at + 4);
        const stop = (end < 0) ? text.length : end + 3;
        result += blank(text.slice(at, stop));
        at = stop;
      } else if (text[at] === '`') {
        let run = 1;
        while (text[at + run] === '`') {
          run++;
        }

        const close = MarkdownDoc.#closingRun(text, at + run, run);

        if (close < 0) {
          result += text.slice(at, at + run);
          at += run;
        } else {
          result += blank(text.slice(at, close + run));
          at = close + run;
        }
      } else {
        result += text[at];
        at++;
      }
    }

    return result;
  }

  /**
   * Finds the backtick run of exactly the given length which closes a code
   * span, before the paragraph ends (a blank line).
   *
   * @param {string} text The text.
   * @param {number} from Where to start looking.
   * @param {number} run The length of the opening run.
   * @returns {number} The index of the closing run, or `-1` if there is none.
   */
  static #closingRun(text, from, run) {
    const paragraphEnd = text.slice(from).search(/\n[ \t]*\n/);
    const limit        = (paragraphEnd < 0) ? text.length : from + paragraphEnd;
    let   at           = from;

    while (at < limit) {
      if (text[at] !== '`') {
        at++;
        continue;
      }

      let length = 1;
      while (text[at + length] === '`') {
        length++;
      }

      if (length === run) {
        return at;
      }

      at += length;
    }

    return -1;
  }

  /**
   * Finds the links in prose.
   *
   * @param {string} text The prose, blanked out.
   * @returns {Array<Link>} The links.
   */
  static #findLinks(text) {
    const links = [];

    for (const match of text.matchAll(MarkdownDoc.#LINK_REGEX)) {
      let destination = match[1] ?? match[2];

      if (destination.startsWith('<')) {
        destination = destination.slice(1, -1);
      }

      const offset = match.index + match[0].indexOf(destination);
      const line   = text.slice(0, offset).split('\n').length;

      links.push(new Link(line, destination));
    }

    return links;
  }

  /**
   * Finds the anchors the headings make.
   *
   * @param {Array<string>} lines The prose lines, blanked out (so that a
   *   heading's code spans are gone), for finding headings.
   * @param {Array<string>} prose The prose lines as written, for their text.
   * @returns {Set<string>} The anchors.
   */
  static #findAnchors(lines, prose) {
    const anchors = new Set();
    const counts  = new Map();

    const add = (heading) => {
      const slug  = MarkdownDoc.slugOf(heading);
      const count = counts.get(slug) ?? 0;

      counts.set(slug, count + 1);
      anchors.add((count === 0) ? slug : `${slug}-${count}`);
    };

    for (let i = 0; i < lines.length; i++) {
      const atx = MarkdownDoc.#ATX_REGEX.exec(lines[i]);

      if (atx) {
        const match = MarkdownDoc.#ATX_REGEX.exec(prose[i]);
        add(match?.[1] ?? '');
      } else if ((i + 1 < lines.length)
          && (lines[i].trim() !== '')
          && !/^\s*([*+-]|\d+\.)\s/.test(lines[i])
          && ((i === 0) || (lines[i - 1].trim() === ''))
          && MarkdownDoc.#SETEXT_REGEX.test(lines[i + 1])) {
        add(prose[i].trim());
        i++;
      }
    }

    return anchors;
  }

  static {
    Object.freeze(this);
  }
}
